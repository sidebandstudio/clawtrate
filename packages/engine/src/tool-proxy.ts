// The engine's tools for a session on a machine bots work on: an MCP address on this computer's
// loopback that the agent's program is given in place of the home's. It takes a request only with
// its session's secret, only by its own loopback host, and a call of a tool only while the turn it
// serves runs (starting the server and listing its tools are taken while it opens too), and
// hands each one to `forward`, which carries it over the link to the home; the home answers it with
// a token that never leaves the home. The secret is made here, is never logged, and goes nowhere
// but to the agent's program, which is told to hide it.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ToolServer } from "@clawtrate/agents";
import { MAX_TOOL_REQUEST_BYTES, MCP_PATH, PROGRESS_MS } from "./tools/server.ts";

/**
 * A request as it goes to the home: the turn it is for, none for one that only starts the tool
 * server (`onlyDiscovery`), the headers MCP reads, and its body.
 */
export interface ToolRequest {
  readonly turnId: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** This computer's own limit asks before changes, and its program leaves that to the home. */
  readonly asks?: true;
  /** The file a call of `send_file` names, as this computer offers it, or why it doesn't (`offer.ts`). */
  readonly offer?: object;
}

export interface ToolAnswer {
  readonly status: number;
  readonly contentType?: string;
  readonly body: string;
}

export interface ToolProxy {
  readonly server: ToolServer;
  close(): void;
}

const FORWARDED = ["content-type", "accept", "mcp-protocol-version"] as const;
/**
 * What a program asks of a tool server as it starts it and lists its tools: Codex does it while it
 * opens a conversation, before any turn. Nothing else is taken outside the turn a session runs.
 */
const DISCOVERY = new Set(["initialize", "notifications/initialized", "tools/list", "ping"]);

/** A request body's JSON-RPC messages, one or a batch; undefined when it is not JSON objects. */
export function messagesOf(body: string): Record<string, unknown>[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const list: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  return list.every((each) => typeof each === "object" && each !== null && !Array.isArray(each))
    ? (list as Record<string, unknown>[])
    : undefined;
}

/**
 * The id of a request that is one call of a tool, and its progress token when it asks for its
 * progress and takes an event stream; undefined for any other request.
 */
function callOf(body: string, accept: string | undefined) {
  const [call, ...more] = messagesOf(body) ?? [];
  if (call?.method !== "tools/call" || more.length > 0) return undefined;
  const meta = (call.params as { _meta?: { progressToken?: unknown } } | undefined)?._meta;
  const streams = accept?.includes("text/event-stream") === true;
  return { id: call.id, token: streams ? meta?.progressToken : undefined };
}

/** One JSON-RPC message as an event of a stream. */
const event = (message: unknown): string => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

/** Whether a request body only starts the tool server or lists its tools, and calls none. */
export const onlyDiscovery = (body: string): boolean =>
  messagesOf(body)?.every((message) => DISCOVERY.has(message.method as string)) === true;
const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** Listens on 127.0.0.1 at a port the system picks; `turn` is the turn the session runs now. */
export async function startToolProxy(
  forward: (request: ToolRequest) => Promise<ToolAnswer>,
  turn: () => string | undefined,
): Promise<ToolProxy> {
  const secret = randomBytes(32).toString("base64url");
  const expected = digest(`Bearer ${secret}`);
  let host = "";

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const given = request.headers.authorization;
    const allowed = given !== undefined && timingSafeEqual(digest(given), expected);
    // A page in a browser on this computer can't reach it: it names another host, or an origin.
    if (!allowed || request.headers.host !== host || request.headers.origin !== undefined) {
      return void response.writeHead(401).end();
    }
    if (new URL(request.url ?? "/", "http://proxy").pathname !== MCP_PATH) {
      return void response.writeHead(404).end();
    }
    if (request.method !== "POST") return void response.writeHead(405, { Allow: "POST" }).end();
    // The turn it came in, taken before its body is read: one that ends meanwhile gives a request
    // no turn's authority, never the next one's.
    const turnId = turn();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > MAX_TOOL_REQUEST_BYTES) return void response.writeHead(413).end();
      chunks.push(chunk as Buffer);
    }
    const headers: Record<string, string> = {};
    for (const name of FORWARDED) {
      const value = request.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    const body = Buffer.concat(chunks).toString("utf8");
    if (!onlyDiscovery(body) && (turnId === undefined || turn() !== turnId)) {
      return void response.writeHead(403).end();
    }
    // The link carries the home's answer in one piece. Meanwhile a program that asked is told the
    // call is under way, as the home tells its own, so it doesn't give a call that waits up.
    const asked = callOf(body, request.headers.accept);
    const token = asked?.token;
    let progress = 0;
    const timer =
      token === undefined
        ? undefined
        : setInterval(() => {
            if (response.destroyed) return;
            if (!response.headersSent)
              response.writeHead(200, { "content-type": "text/event-stream" });
            progress += 1;
            const params = { progressToken: token, progress };
            response.write(event({ jsonrpc: "2.0", method: "notifications/progress", params }));
          }, PROGRESS_MS);
    timer?.unref();
    let answered = false;
    // A program that leaves gives the call up: the home is told, as its own program tells it.
    response.once("close", () => {
      clearInterval(timer);
      if (answered || asked === undefined) return;
      const params = { requestId: asked.id };
      const note = JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params });
      void forward({ turnId, headers, body: note });
    });
    const answer = await forward({ turnId, headers, body }).finally(() => {
      answered = true;
      clearInterval(timer);
    });
    if (!response.headersSent) {
      response.writeHead(answer.status, {
        ...(answer.contentType !== undefined && { "content-type": answer.contentType }),
      });
      return void response.end(answer.body);
    }
    // The stream is open: the answer is its last event, or a failure named for the call.
    let said: unknown;
    try {
      said = answer.status === 200 ? JSON.parse(answer.body) : undefined;
    } catch {
      said = undefined;
    }
    const failed = { code: -32603, message: "The engine didn't answer the call." };
    response.end(event(said ?? { jsonrpc: "2.0", id: asked?.id, error: failed }));
  };

  const http = createServer((request, response) => {
    // After a pause the program could reuse a socket just as its idle timeout closes it.
    response.shouldKeepAlive = false;
    serve(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(502).end();
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = http.address() as { port: number };
  host = `127.0.0.1:${port}`;
  return {
    server: { url: `http://${host}${MCP_PATH}`, bearerToken: secret },
    close() {
      http.close();
      http.closeAllConnections();
    },
  };
}
