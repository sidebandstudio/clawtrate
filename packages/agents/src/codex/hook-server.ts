// The tool server Codex's hooks of a bot that asks are answered from: MCP over HTTP on this
// computer alone, one a session, with a token of its own. It names no tool, so the bot has none of
// it, and it closes with the session.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

/** The server's name in Codex's settings. */
export const HOOK_SERVER_NAME = "clawtrate_asks";
/** The variable that carries its token to Codex, so it never sits on a command line. */
export const HOOK_SERVER_TOKEN_VARIABLE = "CLAWTRATE_ASKS_TOKEN";

/** The most of one request read: past it the call is refused, and Codex runs nothing. */
export const HOOK_REQUEST_MAX_BYTES = 16 * 1024 * 1024;

export interface HookServer {
  readonly url: string;
  readonly token: string;
  close(): void;
}

/**
 * Answers one hook's call: the text Codex reads as the hook's output. `gone` fires when Codex no
 * longer waits for it. One that throws blocks what the hook was asked about.
 */
export type HookAnswer = (
  tool: string,
  input: Readonly<Record<string, unknown>>,
  gone: AbortSignal,
) => Promise<string>;

export async function listenForHooks(answer: HookAnswer): Promise<HookServer> {
  const token = randomBytes(32).toString("hex");
  const server = createServer((request, response) => {
    void serve(request, response, token, answer).catch(() => response.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  server.unref();
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function serve(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
  answer: HookAnswer,
): Promise<void> {
  const refuse = (status: number) => void response.writeHead(status).end();
  const { host, origin, authorization } = request.headers;
  if (origin !== undefined || !/^127\.0\.0\.1:\d+$/u.test(host ?? "")) return refuse(403);
  const given = Buffer.from(authorization ?? "");
  const wanted = Buffer.from(`Bearer ${token}`);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return refuse(401);
  if (request.method !== "POST" || request.url !== "/mcp") return refuse(405);
  const body = await read(request);
  if (body === undefined) return refuse(413);
  const { id, method, params } = JSON.parse(body, asWritten) as {
    id?: string | number;
    method?: string;
    params?: Record<string, unknown>;
  };
  if (id === undefined) return refuse(202);
  const json = (rest: object) =>
    void response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, ...rest }));
  switch (method) {
    case "initialize":
      return json({
        result: {
          protocolVersion: params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: HOOK_SERVER_NAME, version: "1" },
        },
      });
    case "ping":
      return json({ result: {} });
    case "tools/list":
      return json({ result: { tools: [] } });
    case "tools/call": {
      const gone = new AbortController();
      response.on("close", () => gone.abort());
      // Said at once, so nobody gives up on an answer that waits for a person.
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      response.write(": waiting\n\n");
      const input = (params?.arguments ?? {}) as Record<string, unknown>;
      const answered = (async () => answer(String(params?.name), input, gone.signal))();
      const result = await answered.then(
        (text) => ({ content: [{ type: "text", text }] }),
        () => ({ content: [{ type: "text", text: "Not answered" }], isError: true }),
      );
      return void response.end(`data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`);
    }
    default:
      return json({ error: { code: -32601, message: "unknown method" } });
  }
}

/** A number JavaScript would change is kept as it is written, for an answer that gives it back. */
function asWritten(
  this: unknown,
  _name: string,
  value: unknown,
  { source }: { source?: string } = {},
): unknown {
  return typeof value === "number" && source !== undefined && String(value) !== source
    ? (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(source)
    : value;
}

async function read(request: IncomingMessage): Promise<string | undefined> {
  const pieces: Buffer[] = [];
  let bytes = 0;
  for await (const piece of request as AsyncIterable<Buffer>) {
    bytes += piece.length;
    if (bytes > HOOK_REQUEST_MAX_BYTES) return undefined;
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString("utf8");
}
