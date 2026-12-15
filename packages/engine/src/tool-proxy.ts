// The engine's tools for a session on a machine bots work on: an MCP address on this computer's
// loopback that the agent's program is given in place of the home's. It takes a request only with
// its session's secret, only by its own loopback host, and only while the turn it serves runs, and
// hands each one to `forward`, which carries it over the link to the home; the home answers it with
// a token that never leaves the home. The secret is made here, is never logged, and goes nowhere
// but to the agent's program, which is told to hide it.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ToolServer } from "@clawtrate/agents";
import { MAX_TOOL_REQUEST_BYTES, MCP_PATH } from "./tools/server.ts";

/** A request as it goes to the home: the turn it is for, the headers MCP reads, and its body. */
export interface ToolRequest {
  readonly turnId: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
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
    const turnId = turn();
    if (turnId === undefined) return void response.writeHead(403).end();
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
    const answer = await forward({ turnId, headers, body: Buffer.concat(chunks).toString("utf8") });
    response.writeHead(answer.status, {
      ...(answer.contentType !== undefined && { "content-type": answer.contentType }),
    });
    response.end(answer.body);
  };

  const http = createServer((request, response) => {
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
