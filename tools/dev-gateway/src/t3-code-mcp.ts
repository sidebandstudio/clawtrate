// A stand-in for T3 Code's tool server, shaped as T3 Code's own tools are, so the Messaged T3 Code
// card is drawn from a real gateway's tool events (docs/research/provider-accounts-and-t3-code.md,
// B.2 and B.6). It mirrors the send tool of T3 Code 0.1.8-nightly.20261109.4433 (T3_CODE_PINNED):
// its name, its arguments and its result fields. A check that passes against it shows that the card
// handles that contract, not that a real T3 Code accepts the call.
//
// The development gateway runs it as a stdio command server named `t3code`, on instances started
// with `--with-t3-code` (see `devConfig`). It speaks newline-delimited JSON-RPC on stdin and stdout,
// keeps its threads in memory, makes no network request and writes no file. Its ids are seeded and
// numbered in order, so the same calls always get the same answers, and its links use the reserved
// `.example` domain, so they never resolve.
//
// Tools, as the model sees them (`t3code__<tool>`):
//   t3_thread_send { threadId, environmentId?, message, mode?, freshContext?, clientRequestId? }
//     -> { threadId, link, messageId, runId, status, delivery }
//     or an OrchestratorMcpFailure ({code, message}, `isError: true`): `thread_not_found` for a
//     thread it doesn't hold, `invalid_request` for another environment or a message out of bounds,
//     `thread_not_sendable` for `steer` with nothing running.

import { createInterface } from "node:readline";

export const T3_CODE_SERVER = "t3code";
/** The T3 Code build whose send tool this mirrors. */
export const T3_CODE_PINNED = "0.1.8-nightly.20261109.4433";
/** The one environment the stand-in holds; a send that names another is refused. */
export const T3_ENVIRONMENT = "env-stand-in";
/** Its seeded threads, idle until a send starts a run. Ids of the form T3 Code gives MCP threads. */
export const T3_THREADS = [
  "mcp:4f1c9a2e-6b3d-4e8a-9c71-2d5e8f0a3b16",
  "mcp:launch:9e2b7c41d8a3f6e05b19c7d24a6e8f31",
] as const;
/** A thread id it never holds, for the refusal. */
export const T3_MISSING_THREAD = "mcp:00000000-0000-4000-8000-000000000000";
export const T3_LINK_BASE = "https://t3-code.example/threads/";
/** T3 Code's own bound on a sent message (`message (≤120000)`). */
export const T3_MESSAGE_MAX = 120_000;

/** The link a thread's result carries, as T3 Code's hosted link is formed, on an inert domain. */
export const t3Link = (threadId: string, environmentId = T3_ENVIRONMENT) =>
  `${T3_LINK_BASE}${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;

type JsonRpcMessage = { id?: number | string; method?: string; params?: Record<string, unknown> };
type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

const MODES = ["auto", "queue", "steer", "restart"] as const;
type Mode = (typeof MODES)[number];

export const T3_TOOLS = [
  {
    name: "t3_thread_send",
    description:
      `Send a message to any thread. mode:'auto' starts an idle thread, steers a running turn, or ` +
      `queues. queue: new turn. steer: mid-turn update. restart: interrupt and restart. ` +
      `(Development stand-in for T3 Code ${T3_CODE_PINNED}.)`,
    inputSchema: {
      type: "object",
      properties: {
        environmentId: { type: "string" },
        threadId: { type: "string" },
        message: { type: "string", maxLength: T3_MESSAGE_MAX },
        mode: { type: "string", enum: [...MODES] },
        freshContext: { type: "boolean" },
        clientRequestId: { type: "string", maxLength: 256 },
      },
      required: ["threadId", "message"],
    },
  },
];

/** A result as T3 Code's tool server returns it: the object, and the same JSON as one text item. */
const result = (value: Record<string, unknown>, isError = false): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
  ...(isError ? { isError: true } : {}),
});

const failure = (code: string, message: string) =>
  result({ _tag: "OrchestratorMcpFailure", code, message }, true);

export function createT3Code() {
  // Whether each seeded thread has a run going: a send starts one and it keeps going, so a
  // second `auto` send steers it, as T3 Code's would.
  const running = new Map<string, boolean>(T3_THREADS.map((id) => [id, false]));
  const replies = new Map<string, Record<string, unknown>>();
  let messages = 0;
  let runs = 0;

  function send(args: Record<string, unknown>): ToolResult {
    const threadId = typeof args.threadId === "string" ? args.threadId : "";
    const message = typeof args.message === "string" ? args.message : "";
    const environmentId = args.environmentId;
    const mode = (args.mode ?? "auto") as Mode;
    if (!threadId || !message.trim()) {
      return failure("invalid_request", "Pass threadId and a message.");
    }
    if (message.length > T3_MESSAGE_MAX) {
      return failure("invalid_request", `The message is longer than ${T3_MESSAGE_MAX} characters.`);
    }
    if (!MODES.includes(mode)) {
      return failure("invalid_request", `mode is one of ${MODES.join(", ")}.`);
    }
    if (environmentId !== undefined && environmentId !== T3_ENVIRONMENT) {
      return failure(
        "invalid_request",
        `The stand-in holds only environment ${T3_ENVIRONMENT}, not ${String(environmentId)}.`,
      );
    }
    if (!running.has(threadId)) {
      return failure("thread_not_found", `No thread ${threadId} in this environment.`);
    }
    const key = typeof args.clientRequestId === "string" ? args.clientRequestId : null;
    const replayed = key ? replies.get(`${threadId}\n${key}`) : undefined;
    if (replayed) return result(replayed);
    const busy = running.get(threadId) === true;
    if (mode === "steer" && !busy) {
      return failure("thread_not_sendable", "Nothing is running on this thread to steer.");
    }
    // freshContext never steers: on a running thread it queues.
    const delivery =
      mode === "restart"
        ? "restarted"
        : mode === "queue" || (busy && args.freshContext === true)
          ? "queued"
          : busy
            ? "steered"
            : "started";
    messages += 1;
    if (delivery !== "steered") runs += 1;
    running.set(threadId, true);
    const out = {
      threadId,
      link: t3Link(threadId),
      messageId: `message-${messages}`,
      runId: `run-${runs}`,
      status: delivery === "queued" ? "queued" : "running",
      delivery,
    };
    if (key) replies.set(`${threadId}\n${key}`, out);
    return result(out);
  }

  /** Handle one message; returns the reply to write, or null for a notification. */
  function handle(message: JsonRpcMessage): Record<string, unknown> | null {
    const { id, method, params } = message;
    if (id === undefined) return null;
    const reply = (value: unknown) => ({ jsonrpc: "2.0", id, result: value });
    const fail = (code: number, text: string) => ({
      jsonrpc: "2.0",
      id,
      error: { code, message: text },
    });
    switch (method) {
      case "initialize":
        return reply({
          protocolVersion: (params?.protocolVersion as string | undefined) ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "T3 Code", version: T3_CODE_PINNED },
        });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: T3_TOOLS });
      case "tools/call": {
        const args = (params?.arguments as Record<string, unknown> | undefined) ?? {};
        if (params?.name === "t3_thread_send") return reply(send(args));
        return fail(-32602, `unknown tool ${String(params?.name)}`);
      }
      case "resources/list":
        return reply({ resources: [] });
      case "prompts/list":
        return reply({ prompts: [] });
      default:
        return fail(-32601, `method not found: ${String(method)}`);
    }
  }

  return { handle };
}

if (import.meta.main) {
  const server = createT3Code();
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    const out = server.handle(message);
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
  });
  lines.on("close", () => process.exit(0));
}
