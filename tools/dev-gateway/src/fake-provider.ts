// A scripted model server that speaks the OpenAI Chat Completions streaming API.
// The development gateway registers it as a custom `openai-completions` provider.
// Replies are deterministic: the same conversation always streams the same chunks.

import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { MODEL_ID } from "./env.ts";
import { ScriptedAccounts, type FailureStatus, type ScriptedFailure } from "./scripted-accounts.ts";
import { IMAGES_PATH, imagesAnswer } from "./scripted-images.ts";
import {
  effectivePrompt,
  lastUserText,
  messageText,
  gatewayTurnPrompt,
  NO_REPLY_WRITTEN,
  planReply,
  SILENT_REPLY,
  runtimeFacts,
  toolResults,
  type ChatMessage,
  type ReplyStep,
} from "./scripts.ts";

export const FAKE_MODEL_ID = MODEL_ID;

/** Where the gateway's Ollama search provider asks a local host first. */
export const WEB_SEARCH_PATH = "/api/experimental/web_search";

/** Three fixed results on the reserved `.example` domain; nothing is fetched. */
export function scriptedSearchResults(query: string) {
  const topic = query.trim() || "your search";
  return {
    results: [1, 2, 3].map((n) => ({
      title: `Result ${n} for ${topic}`,
      url: `https://search.example/results/${n}`,
      content: `A scripted search result (${n} of 3) about ${topic}.`,
    })),
  };
}

type ToolSpec = { type?: string; function?: { name?: string } };

type CompletionRequest = {
  model?: string;
  messages?: ChatMessage[];
  tools?: ToolSpec[];
  stream?: boolean;
};

export type FakeProviderOptions = {
  port: number;
  host?: string;
  /** Delay between streamed chunks, in milliseconds. */
  chunkDelayMs?: number;
  log?: (line: string) => void;
  /** When set, the last request body is written here for debugging. */
  dumpPath?: string;
  /** The scripted pages' origin, for the browser scenarios. */
  pagesOrigin?: string;
  /** The iOS checks write their task key here while they need its stream to stay open. */
  streamHoldFile?: string;
  /** The instance was started with `--with-skill-review`: answer the gateway's skill reviews. */
  skillReview?: boolean;
  /** How long a held reply waits for its check (`ReplyHolds`); fifteen minutes unless set. */
  replyHoldLimitMs?: number;
  /** The exact host and port of the named iPhone check's local TLS stand-in. */
  t3HttpsAuthority?: string;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Where a check holds a task's scripted replies open before their end (`ReplyHolds`). */
export const HOLD_PATH = "/scripted/hold";
/**
 * How long a held reply waits for its check before it fails, so a check that died frees its task.
 * F-058 holds its first task's reply while the phone opens and sends in the second; on a loaded
 * hosted runner that took over five minutes (run 47238544121).
 */
const HOLD_LIMIT_MS = 15 * 60_000;

/**
 * One reply waiting at its end: whether it must still wait, until when (`limit`), its leaving,
 * and the end of its task's hold when no check let it go in time (`expire`).
 */
type HeldReply = { waiting: () => boolean; limit: number; leave: () => void; expire: () => void };

/**
 * Holds a check puts on a task's replies, so it can act while the gateway waits on the model.
 * While a task is held, each reply streamed in it sends all its steps and then waits before its
 * end (the gateway has the message's text, and writes its row only at the end), until the check
 * lets the oldest waiting reply end (`next`) or lifts the hold (`release`).
 */
export class ReplyHolds {
  private readonly holds = new Map<
    string,
    { reached: number; waiting: Set<number>; freed: Set<number> }
  >();

  private readonly limitMs: number;

  constructor(limitMs = HOLD_LIMIT_MS) {
    this.limitMs = limitMs;
  }

  hold(session: string): void {
    if (!this.holds.has(session))
      this.holds.set(session, { reached: 0, waiting: new Set(), freed: new Set() });
  }

  /** Lets the oldest reply waiting in `session` end; false when none waits. */
  next(session: string): boolean {
    const hold = this.holds.get(session);
    // A set keeps the order its tickets came in: the first not yet let go is the oldest.
    for (const ticket of hold?.waiting ?? []) {
      if (hold!.freed.has(ticket)) continue;
      hold!.freed.add(ticket);
      return true;
    }
    return false;
  }

  release(session: string): void {
    this.holds.delete(session);
  }

  /** Whether `session` is held, how many replies reached their end since, and how many wait. */
  state(session: string) {
    const hold = this.holds.get(session);
    return {
      session,
      held: hold !== undefined,
      reached: hold?.reached ?? 0,
      waiting: hold ? hold.waiting.size - hold.freed.size : 0,
    };
  }

  /** A reply in `session` reaches its end: it waits while this says so, or not at all (null). */
  arrive(session: string): HeldReply | null {
    const hold = this.holds.get(session);
    if (!hold) return null;
    const ticket = ++hold.reached;
    hold.waiting.add(ticket);
    return {
      waiting: () => this.holds.get(session) === hold && !hold.freed.has(ticket),
      limit: Date.now() + this.limitMs,
      leave: () => {
        hold.waiting.delete(ticket);
        hold.freed.delete(ticket);
      },
      // The check that held the task is gone: the task's later replies are not held again, and
      // those still waiting end.
      expire: () => {
        if (this.holds.get(session) === hold) this.holds.delete(session);
      },
    };
  }
}

/** Split text into small word-aligned pieces so the gateway sees a real stream. */
export function chunkText(text: string, size = 24): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const word of text.split(/(?<=\s)/)) {
    if (current.length + word.length > size && current) {
      pieces.push(current);
      current = "";
    }
    current += word;
  }
  if (current) pieces.push(current);
  return pieces;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function completionId(messages: ChatMessage[]): string {
  // Stable per conversation length, so retries of the same request match.
  return `chatcmpl-scripted-${messages.length}`;
}

/**
 * How long the scripted model keeps a stream open while an iOS check holds it (`streamHoldFile`).
 * It must be the longer of two limits, this one and the longest a check can hold a run: a model
 * that ends the stream first ends the run while the check still holds it, and the check fails at
 * a step that expects the run held (#1164). A check holds a run at most until the run's
 * `--timeout`, its limit on the gateway, which `runLimit` in apps/mobile/simulator/held-runs.ts
 * derives from the check's steps. This is the longest `--timeout`, F-020's first run's 3029 s
 * (its flows' limits while held and after release, and a margin for each flow's start, its look at
 * an avatar, the run's own time with the wait for the gateway to report it, and one driver start), and 5 minutes more,
 * so the run's limit and the CLI's wait, 30 s after it, both come first.
 * apps/mobile/test/held-runs.test.ts checks that it covers every held run's `--timeout`.
 * A stream no check releases still ends when it runs out, and its run with it, as before.
 */
export const STREAM_HOLD_LIMIT_MS = (3029 + 5 * 60) * 1000;

function heldSession(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function streamSteps(
  res: ServerResponse,
  model: string,
  id: string,
  steps: ReplyStep[],
  delayMs: number,
  held?: () => boolean,
  atEnd?: () => HeldReply | null,
): Promise<void> {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const created = 1_767_225_600; // fixed timestamp keeps output deterministic
  const send = (delta: Record<string, unknown>, finishReason: string | null = null) => {
    const chunk = {
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  };

  send({ role: "assistant", content: "" });
  let finish = "stop";
  let toolIndex = 0;
  for (const step of steps) {
    if (step.kind === "reasoning") {
      for (const piece of chunkText(step.text)) {
        if (res.destroyed) return;
        send({ reasoning_content: piece });
        await sleep(step.delayMs ?? delayMs);
      }
    } else if (step.kind === "text") {
      for (const piece of chunkText(step.text)) {
        // A stopped run closes the request; stop streaming into it.
        if (res.destroyed) return;
        send({ content: piece });
        await sleep(step.delayMs ?? delayMs);
      }
    } else if (step.kind === "tool") {
      const args = JSON.stringify(step.arguments);
      send({
        tool_calls: [
          {
            index: toolIndex,
            id: step.id,
            type: "function",
            function: { name: step.name, arguments: "" },
          },
        ],
      });
      for (const piece of chunkText(args, step.argumentPiece ?? 32)) {
        send({ tool_calls: [{ index: toolIndex, function: { arguments: piece } }] });
        await sleep(delayMs);
      }
      toolIndex += 1;
      finish = "tool_calls";
    }
  }
  const reply = atEnd?.();
  if (reply) {
    try {
      let beat = Date.now();
      while (!res.destroyed && reply.waiting()) {
        if (Date.now() >= reply.limit) {
          reply.expire();
          res.destroy(new Error("No check let the held reply end"));
          return;
        }
        // An empty chunk now and then, as below, keeps the stream alive while it waits.
        if (Date.now() - beat >= 1_000) {
          send({});
          beat = Date.now();
        }
        await sleep(50);
      }
    } finally {
      reply.leave();
    }
  }
  const deadline = Date.now() + STREAM_HOLD_LIMIT_MS;
  while (!res.destroyed && held?.()) {
    if (Date.now() >= deadline) {
      res.destroy(new Error("The iOS check did not release the scripted stream"));
      return;
    }
    send({});
    await sleep(1_000);
  }
  if (res.destroyed) return;
  send({}, finish);
  const usage = { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 };
  res.write(
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [], usage })}\n\n`,
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

function nonStreamingBody(model: string, id: string, steps: ReplyStep[]) {
  const text = steps
    .filter((s) => s.kind === "text")
    .map((s) => s.text)
    .join("");
  const reasoning = steps
    .filter((s) => s.kind === "reasoning")
    .map((s) => s.text)
    .join("");
  const toolCalls = steps.flatMap((s) =>
    s.kind === "tool"
      ? [
          {
            id: s.id,
            type: "function",
            function: { name: s.name, arguments: JSON.stringify(s.arguments) },
          },
        ]
      : [],
  );
  return {
    id,
    object: "chat.completion",
    created: 1_767_225_600,
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: text,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toolCalls.length ? "tool_calls" : "stop",
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 },
  };
}

/** Where the scenario check reads the tools the gateway offered in a session. */
export const OFFERED_TOOLS_PATH = "/scripted/offered-tools";
/** The latest picture a request carried (a `computer` screenshot), as its data URL: GET only. */
export const LAST_IMAGE_PATH = "/scripted/last-image";
/** What the latest `#computer` turn's requests carried (`ComputerTurn`): GET only. */
export const COMPUTER_TURN_PATH = "/scripted/computer-turn";

/**
 * The latest `#computer` or `#computer-hold` turn as the scripted model was sent it, in fixed
 * terms only: how many requests it took, whether the gateway offered the `computer` tool and the
 * model takes pictures, each `computer` result's own code (`COMPUTER_REFUSED`, …) or "answered",
 * and what the model's last answer was.
 */
export type ComputerTurn = {
  requests: number;
  computerOffered: boolean;
  results: string[];
  lastAnswer:
    "a tool call" | "used" | "refused" | "asked for the points" | "no screenshot size" | "other";
};

/** A `computer` result's own code: the first CODE: in its text, else "answered". */
export function resultCode(text: string): string {
  return /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+):/.exec(text)?.[1] ?? "answered";
}

function answerKind(steps: ReplyStep[]): ComputerTurn["lastAnswer"] {
  if (steps.some((step) => step.kind === "tool")) return "a tool call";
  const text = steps.findLast((step) => step.kind === "text");
  const words = text && "text" in text ? text.text : "";
  return /^Used the computer: \d+ calls|^Held and let go/.test(words)
    ? "used"
    : words.startsWith("The computer refused")
      ? "refused"
      : words.startsWith("Name the points")
        ? "asked for the points"
        : words.startsWith("The screenshot had no size")
          ? "no screenshot size"
          : "other";
}
/** The turns the gateway started itself in a session and the scripted model answered quietly, by the prompt each was. */
export const QUIET_TURNS_PATH = "/scripted/quiet-turns";
/** Where a check reads the system prompt the latest model request in a session carried. */
export const SYSTEM_PROMPT_PATH = "/scripted/system-prompt";

/** A scripted account failure, in the shape the providers' APIs answer it. */
function failureBody({ status, message }: ScriptedFailure) {
  const fixed = defaultFailure(status);
  return message === undefined ? fixed : { ...fixed, message };
}

function defaultFailure(status: FailureStatus) {
  if (status === 401) {
    return {
      message: "Invalid API key (scripted)",
      type: "authentication_error",
      code: "invalid_api_key",
    };
  }
  if (status === 402) {
    return {
      message: "You exceeded your current quota (scripted insufficient credits)",
      type: "insufficient_quota",
      code: "insufficient_quota",
    };
  }
  return {
    message: "Rate limit reached (scripted)",
    type: "rate_limit_exceeded",
    code: "rate_limit_exceeded",
  };
}

export function startFakeProvider(options: FakeProviderOptions) {
  const delayMs = options.chunkDelayMs ?? 8;
  // Which account each request came from, failures per account, and the
  // scripted sign-ins (scripted-accounts.ts).
  const holds = new ReplyHolds(options.replyHoldLimitMs);
  const accounts = new ScriptedAccounts({
    baseUrl: () => {
      const address = server.address();
      return `http://127.0.0.1:${typeof address === "object" && address ? address.port : options.port}`;
    },
  });
  // The tool names of the latest model request in each session, as evidence
  // of which tools the gateway really offers a bot.
  const offered = new Map<string, string[]>();
  /** The latest picture a request carried, for a check to read what the model saw. */
  let lastImage: string | null = null;
  /** The latest `#computer` turn (`ComputerTurn`), and the prompt it was for. */
  let computerTurn: (ComputerTurn & { prompt: string }) | null = null;
  // The system text of the latest model request in each session, as evidence
  // of what the gateway really tells a bot (a plugin's prompt additions).
  const systems = new Map<string, string>();
  // The model's copy of the latest user message in each session, as evidence of what the
  // gateway adds to a person's words (Clawtrate's marker, #666).
  const users = new Map<string, string>();
  // Gateway-started turns answered with the silent reply, which leave no trace
  // in the gateway's history, counted per session.
  const quiet = new Map<string, string[]>();
  const log = options.log ?? (() => {});
  const server = createServer((req, res) => {
    void (async () => {
      // The gateway's egress proxy points here (`proxy.proxyUrl` in devConfig):
      // a request for another host arrives in absolute form, and is refused.
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(req.url ?? "")) {
        log(`refused a request beyond loopback: ${req.method} ${beyondLoopback(req.url!)}`);
        sendJson(res, 403, { error: { message: "nothing beyond loopback", type: "refused" } });
        return;
      }
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && url.pathname === "/v1/models") {
        sendJson(res, 200, {
          object: "list",
          data: [{ id: FAKE_MODEL_ID, object: "model", owned_by: "clawtrate-dev" }],
        });
        return;
      }
      if (req.method === "GET" && url.pathname === LAST_IMAGE_PATH) {
        sendJson(res, 200, { image: lastImage });
        return;
      }
      if (req.method === "GET" && url.pathname === COMPUTER_TURN_PATH) {
        const { prompt: _prompt, ...turn } = computerTurn ?? { prompt: "" };
        sendJson(res, 200, { turn: computerTurn ? turn : null });
        return;
      }
      if (req.method === "GET" && url.pathname === OFFERED_TOOLS_PATH) {
        const session = url.searchParams.get("session") ?? "";
        sendJson(res, 200, { session, tools: offered.get(session) ?? null });
        return;
      }
      if (req.method === "GET" && url.pathname === SYSTEM_PROMPT_PATH) {
        const session = url.searchParams.get("session") ?? "";
        sendJson(res, 200, {
          session,
          system: systems.get(session) ?? null,
          user: users.get(session) ?? null,
        });
        return;
      }
      if (url.pathname === HOLD_PATH) {
        if (req.method === "GET") {
          sendJson(res, 200, holds.state(url.searchParams.get("session") ?? ""));
          return;
        }
        let body: { session?: unknown; action?: unknown } = {};
        try {
          const parsed: unknown = JSON.parse(await readBody(req));
          // Only an object names a task: `null`, a number or a list is a request without one.
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
            body = parsed as typeof body;
        } catch {
          // answered below as a request without a task
        }
        const session = typeof body.session === "string" ? body.session : "";
        if (req.method !== "POST" || !session) {
          sendJson(res, 400, { error: { message: "POST {session, action}", type: "invalid" } });
          return;
        }
        if (body.action === "hold") holds.hold(session);
        else if (body.action === "release") holds.release(session);
        else if (body.action !== "next" || !holds.next(session)) {
          const message = body.action === "next" ? "no reply is waiting" : "unknown action";
          sendJson(res, 409, { error: { message, type: "invalid" } });
          return;
        }
        log(`hold ${String(body.action)} ${session}`);
        sendJson(res, 200, holds.state(session));
        return;
      }
      if (req.method === "GET" && url.pathname === QUIET_TURNS_PATH) {
        const session = url.searchParams.get("session") ?? "";
        sendJson(res, 200, { session, prompts: quiet.get(session) ?? [] });
        return;
      }
      if (req.method === "POST" && url.pathname === WEB_SEARCH_PATH) {
        // The gateway's Ollama web search provider, pointed here by the config.
        let query = "";
        try {
          query = String((JSON.parse(await readBody(req)) as { query?: unknown }).query ?? "");
        } catch {
          // an unreadable body is answered with no query
        }
        log(`web search ${JSON.stringify(query.slice(0, 80))}`);
        sendJson(res, 200, scriptedSearchResults(query));
        return;
      }
      if (req.method === "POST" && url.pathname === IMAGES_PATH) {
        // The gateway's LiteLLM image provider, pointed here by `--with-images`.
        let body: unknown = null;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          // an unreadable body still gets the picture
        }
        const answer = imagesAnswer(body, req.headers.authorization);
        log(`image request: ${answer.status}`);
        sendJson(res, answer.status, answer.body);
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        const raw = await readBody(req);
        let body: CompletionRequest;
        try {
          body = JSON.parse(raw) as CompletionRequest;
        } catch {
          sendJson(res, 400, { error: { message: "invalid JSON body", type: "invalid_request" } });
          return;
        }
        if (options.dumpPath) writeFileSync(options.dumpPath, JSON.stringify(body, null, 1));
        const messages = body.messages ?? [];
        for (const message of messages)
          if (Array.isArray(message.content))
            for (const part of message.content as { type?: string; image_url?: { url?: string } }[])
              if (part.type === "image_url" && typeof part.image_url?.url === "string")
                lastImage = part.image_url.url;
        const toolNames = (body.tools ?? [])
          .map((tool) => tool.function?.name)
          .filter((name): name is string => typeof name === "string");
        const session = runtimeFacts(messages).sessionKey;
        const { failure: accountFailure, record } = accounts.observe({
          authorization: req.headers.authorization,
          model: body.model ?? null,
          session: session ?? null,
        });
        if (accountFailure) {
          log(
            `completion failing with ${accountFailure.status} for its account (or no credential)`,
          );
          if (accountFailure.status === 429) res.setHeader("retry-after", "1");
          sendJson(res, accountFailure.status, { error: failureBody(accountFailure) });
          return;
        }
        if (session) offered.set(session, [...toolNames].sort());
        if (session) {
          // As the model has it now: 2026.11.10 sends changes to it as messages of their own.
          systems.set(session, effectivePrompt(messages));
          const user = lastUserText(messages);
          if (user !== null) users.set(session, user);
        }
        const steps = planReply(messages, new Set(toolNames), {
          pagesOrigin: options.pagesOrigin ?? null,
          skillReview: options.skillReview === true,
        });
        if (
          session &&
          steps.length === 1 &&
          steps[0]!.kind === "text" &&
          steps[0]!.text === SILENT_REPLY
        ) {
          quiet.set(session, [
            ...(quiet.get(session) ?? []),
            gatewayTurnPrompt(messages) ?? "other",
          ]);
        }
        const prompt = lastUserText(messages);
        if (prompt !== null && /#computer(?:-hold)?\b/.test(prompt)) {
          const at = messages.findLastIndex((m) => m.role === "user" && messageText(m) === prompt);
          computerTurn = {
            prompt,
            requests: computerTurn?.prompt === prompt ? computerTurn.requests + 1 : 1,
            computerOffered: toolNames.includes("computer"),
            results: toolResults(messages.slice(at + 1))
              .filter(({ name }) => name === "computer")
              .map(({ text }) => resultCode(text)),
            lastAnswer: answerKind(steps),
          };
        }
        const model = body.model ?? FAKE_MODEL_ID;
        const id = completionId(messages);
        const failure = steps.find((step) => step.kind === "fail");
        if (failure) accounts.answered(record, failure.status);
        if (failure) {
          log(`completion messages=${messages.length} failing with ${failure.status}`);
          sendJson(res, failure.status, {
            error: {
              message: failure.message,
              type: "invalid_request_error",
              code: "scripted_failure",
            },
          });
          return;
        }
        const last = messages.at(-1);
        log(
          `completion messages=${messages.map((m) => m.role[0]).join("")} tools=${toolNames.length} steps=${steps.map((s) => s.kind).join(",")} last=${last?.role ?? "-"}:${JSON.stringify(messageText(last ?? { role: "user" }).slice(0, 200))}`,
        );
        // A prompt with no script, whole, so a seed that stopped on one can be read (#1082).
        if (steps.some((step) => step.kind === "text" && step.text.startsWith(NO_REPLY_WRITTEN))) {
          log(
            `no reply written for user:${JSON.stringify((lastUserText(messages) ?? "").slice(0, 2000))}`,
          );
        }
        if (body.stream === false) {
          sendJson(res, 200, nonStreamingBody(model, id, steps));
          return;
        }
        const holdFile = options.streamHoldFile;
        await streamSteps(
          res,
          model,
          id,
          steps,
          delayMs,
          holdFile && session ? () => heldSession(holdFile) === session : undefined,
          session ? () => holds.arrive(session) : undefined,
        );
        return;
      }
      if (url.pathname.startsWith("/scripted/") && (await accounts.handle(req, res, url))) return;
      sendJson(res, 404, { error: { message: "not found", type: "not_found" } });
    })().catch((error: unknown) => {
      log(`error ${String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { error: { message: "internal error" } });
      else res.end();
    });
  });
  // The iPhone check's own TLS fixture is the only tunnel this proxy can open.
  server.on("connect", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // A client may reset the tunnel before or while the refusal is written. That ends this socket
    // alone: Node hands a tunnel's socket over with no 'error' listener, and an error on it would
    // otherwise end the whole scripted model, and every check after it with "fetch failed".
    socket.on("error", () => socket.destroy());
    if (options.t3HttpsAuthority && req.url === options.t3HttpsAuthority) {
      const [host, port] = options.t3HttpsAuthority.split(":");
      const peer = connect({ host, port: Number(port) }, () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) peer.write(head);
        socket.pipe(peer).pipe(socket);
      });
      peer.on("error", () => socket.destroy());
      socket.on("close", () => peer.destroy());
      return;
    }
    log(`refused a request beyond loopback: CONNECT ${req.url ?? ""}`);
    socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
  });
  server.listen(options.port, options.host ?? "127.0.0.1");
  return server;
}

/** The scheme, host and path of a proxied request, without its query. */
function beyondLoopback(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "(an unreadable address)";
  }
}
