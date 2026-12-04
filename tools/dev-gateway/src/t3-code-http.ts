// A stand-in for T3 Code's own MCP endpoint and its sign-in, over HTTP, so a development gateway
// signs in to "T3 Code" for real: the gateway's own Settings › MCP page starts it, the person
// approves on the stand-in's page with one press, and the gateway's calls then carry the token.
// It follows T3 Code's published source at commit e82da03f7687271d242ab6383f38199e4ce241dd
// (`apps/server/src/auth/McpOAuth.ts`, `mcpOAuthHttp.ts`, `packages/contracts/src/environmentHttp.ts`,
// `apps/server/src/mcp/McpHttpServer.ts`):
//   GET  /.well-known/oauth-protected-resource[/mcp]  {resource, authorization_servers, scopes…}
//   GET  /.well-known/oauth-authorization-server      the issuer's endpoints, S256, no client secret
//   POST /oauth/mcp/register                          dynamic registration (RFC 7591)
//   GET  /oauth/mcp/authorize                         checks the request, then T3 Code's page
//   GET  /connect-agent                               the approve page: one button
//   POST /connect-agent                               approves: back to the client with a code
//   POST /oauth/mcp/token                             authorization_code with PKCE, one use
//   POST /oauth/mcp/revoke                            withdraws a token
//   POST /mcp                                         Streamable HTTP JSON-RPC; without a valid
//                                                     token, 401 with T3 Code's challenge
// and two of its own, for a check: GET /stand-in/log (what happened, counts and tool names, never a
// code or token) and POST /stand-in/revoke (every sign-in withdrawn, as T3 Code's Settings › Sharing
// & access would).
// What it simplifies, and says so: the approve page stands in for T3 Code's whole approval (a
// T3 Connect account, a browser already signed in, or a pairing code) and always grants full
// access; codes and tokens are random and kept in memory. The tools are those of the stdio
// stand-in (`t3-code-mcp.ts`), the send tool alone. It listens on loopback only and fetches
// nothing. The development gateway runs it in its scripted provider's process on an instance
// started with `--with-t3-code-sign-in`, on a port of the instance's own block.

import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { isNamedInstancePort, PROVIDER_PORT_OFFSET, T3_CODE_PORT_OFFSET } from "./instance.ts";
import { createT3Code } from "./t3-code-mcp.ts";

/** T3 Code's two MCP scopes (`MCP_OAUTH_SCOPES`). */
export const T3_OAUTH_SCOPES = ["orchestration:read", "orchestration:operate"];
/** The approve page's one button. */
export const T3_APPROVE_LABEL = "Approve";
const CODE_TTL_MS = 60_000;
/** T3 Code's sign-ins last 30 days. */
const TOKEN_TTL_S = 30 * 24 * 60 * 60;
const MAX_BODY = 64 * 1024;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

type Client = { id: string; name: string; redirectUris: string[] };
type Pending = { clientId: string; redirectUri: string; challenge: string; expiresAt: number };

/** What happened at the stand-in, for a check to read. */
export type T3HttpLog = {
  registered: number;
  approved: number;
  tokens: number;
  /** Tool calls that carried a valid token, by tool name only. */
  calls: string[];
  /** MCP requests refused for want of a valid token. */
  refused: number;
  /** MCP requests answered, each with a valid token. */
  served: number;
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const redirectAllowed = (value: string) => {
  if (value.includes("#")) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname))) &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
};

const html = (body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>T3 Code</title><body>${body}</body></html>`;
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function bodyOf(request: IncomingMessage): Promise<string> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("body too large");
    parts.push(chunk as Buffer);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** A form or JSON body as one record of strings. */
function fields(text: string, type: string | undefined): Record<string, string> {
  if ((type ?? "").includes("application/json")) {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
  }
  return Object.fromEntries(new URLSearchParams(text));
}

export function createT3CodeHttp(say: (line: string) => void = () => {}) {
  const tools = createT3Code();
  const clients = new Map<string, Client>();
  const codes = new Map<string, Pending>();
  const tokens = new Map<string, number>();
  const log: T3HttpLog = {
    registered: 0,
    approved: 0,
    tokens: 0,
    calls: [],
    refused: 0,
    served: 0,
  };
  let origin = "http://127.0.0.1";

  const send = (
    response: ServerResponse,
    status: number,
    body: string,
    headers: Record<string, string> = {},
  ) => {
    response.writeHead(status, { "cache-control": "no-store", ...headers });
    response.end(body);
  };
  const json = (response: ServerResponse, status: number, value: unknown, headers = {}) =>
    send(response, status, JSON.stringify(value), {
      "content-type": "application/json",
      ...headers,
    });
  const redirect = (response: ServerResponse, to: string) =>
    send(response, 302, "", { location: to, "referrer-policy": "no-referrer" });

  const protectedResource = () => ({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: T3_OAUTH_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "T3 Code",
  });
  const authorizationServer = () => ({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/mcp/authorize`,
    token_endpoint: `${origin}/oauth/mcp/token`,
    registration_endpoint: `${origin}/oauth/mcp/register`,
    revocation_endpoint: `${origin}/oauth/mcp/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: T3_OAUTH_SCOPES,
    authorization_response_iss_parameter_supported: true,
  });

  /** The authorization request, checked as T3 Code checks it; a string says why it is refused. */
  function authorization(params: URLSearchParams): Pending | string {
    const client = clients.get(params.get("client_id") ?? "");
    if (!client) return "The client is unknown.";
    const redirectUri = params.get("redirect_uri") ?? "";
    if (!client.redirectUris.includes(redirectUri)) return "The redirect URI is not registered.";
    if (params.get("response_type") !== "code") return "Only response_type=code is supported.";
    const challenge = params.get("code_challenge") ?? "";
    if (params.get("code_challenge_method") !== "S256" || !CHALLENGE.test(challenge))
      return "PKCE with code_challenge_method=S256 is required.";
    const resource = params.get("resource");
    if (resource !== null && resource.replace(/\/+$/, "") !== `${origin}/mcp`)
      return `This server only issues tokens for ${origin}/mcp.`;
    return { clientId: client.id, redirectUri, challenge, expiresAt: Date.now() + CODE_TTL_MS };
  }

  function withParams(base: string, params: Record<string, string | null>): string {
    const url = new URL(base);
    for (const [key, value] of Object.entries(params))
      if (value !== null) url.searchParams.set(key, value);
    return url.toString();
  }

  /** The bearer token of a request, when it is one the stand-in issued and still holds. */
  function bearer(request: IncomingMessage): "valid" | "invalid" | "none" {
    const header = request.headers.authorization ?? "";
    const match = /^Bearer (\S+)$/.exec(header);
    if (!match) return "none";
    const expires = tokens.get(match[1]!);
    return expires !== undefined && expires > Date.now() ? "valid" : "invalid";
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", origin);
    const path = url.pathname;
    if (request.method === "GET" && path.startsWith("/.well-known/oauth-protected-resource"))
      return json(response, 200, protectedResource());
    if (request.method === "GET" && path === "/.well-known/oauth-authorization-server")
      return json(response, 200, authorizationServer());
    if (request.method === "POST" && path === "/oauth/mcp/register") {
      const metadata = JSON.parse(await bodyOf(request)) as {
        client_name?: unknown;
        redirect_uris?: unknown;
      };
      const uris = Array.isArray(metadata.redirect_uris) ? metadata.redirect_uris : [];
      if (uris.length === 0 || !uris.every((u) => typeof u === "string" && redirectAllowed(u)))
        return json(response, 400, {
          error: "invalid_redirect_uri",
          error_description: "Redirect URIs must be https, or http on loopback.",
        });
      const client: Client = {
        id: randomBytes(16).toString("base64url"),
        name: typeof metadata.client_name === "string" ? metadata.client_name : "MCP client",
        redirectUris: uris as string[],
      };
      clients.set(client.id, client);
      log.registered += 1;
      say(`T3 Code stand-in: registered ${client.name}`);
      return json(response, 201, {
        client_id: client.id,
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    if (request.method === "GET" && path === "/oauth/mcp/authorize") {
      const checked = authorization(url.searchParams);
      if (typeof checked === "string")
        return send(response, 400, html(`<p>${escape(checked)}</p>`));
      return redirect(response, `/connect-agent${url.search}`);
    }
    if (path === "/connect-agent") {
      const params =
        request.method === "POST" ? new URLSearchParams(await bodyOf(request)) : url.searchParams;
      const checked = authorization(params);
      if (typeof checked === "string")
        return send(response, 400, html(`<p>${escape(checked)}</p>`));
      if (request.method === "GET") {
        const client = clients.get(checked.clientId)!;
        const hidden = [...params]
          .map(([k, v]) => `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`)
          .join("");
        return send(
          response,
          200,
          html(
            `<h1>Connect ${escape(client.name)} to T3 Code</h1><p>Development stand-in: approving gives full access.</p><form method="post">${hidden}<button type="submit">${T3_APPROVE_LABEL}</button></form>`,
          ),
          { "content-type": "text/html; charset=utf-8" },
        );
      }
      const code = randomBytes(32).toString("base64url");
      codes.set(code, checked);
      log.approved += 1;
      say("T3 Code stand-in: approved");
      return redirect(
        response,
        withParams(checked.redirectUri, { code, state: params.get("state"), iss: origin }),
      );
    }
    if (request.method === "POST" && path === "/oauth/mcp/token") {
      const token = fields(await bodyOf(request), request.headers["content-type"]);
      const fail = (error: string, description: string) =>
        json(response, 400, { error, error_description: description });
      if (token.grant_type !== "authorization_code")
        return fail("unsupported_grant_type", "Only authorization_code is supported.");
      if (!token.code || !token.redirect_uri || !token.client_id || !token.code_verifier)
        return fail(
          "invalid_request",
          "code, redirect_uri, client_id and code_verifier are required.",
        );
      // A presented code is spent even when a later check fails.
      const pending = codes.get(token.code);
      codes.delete(token.code);
      const verifies =
        VERIFIER.test(token.code_verifier) &&
        pending !== undefined &&
        createHash("sha256").update(token.code_verifier).digest("base64url") === pending.challenge;
      if (
        !pending ||
        pending.expiresAt <= Date.now() ||
        pending.clientId !== token.client_id ||
        pending.redirectUri !== token.redirect_uri ||
        !verifies
      )
        return fail("invalid_grant", "The authorization code is invalid or expired.");
      const access = randomBytes(32).toString("base64url");
      tokens.set(access, Date.now() + TOKEN_TTL_S * 1000);
      log.tokens += 1;
      say("T3 Code stand-in: signed in");
      return json(response, 200, {
        access_token: access,
        token_type: "Bearer",
        expires_in: TOKEN_TTL_S,
        scope: T3_OAUTH_SCOPES.join(" "),
      });
    }
    if (request.method === "POST" && path === "/oauth/mcp/revoke") {
      const { token } = fields(await bodyOf(request), request.headers["content-type"]);
      if (token) tokens.delete(token);
      return send(response, 200, "");
    }
    if (path === "/mcp") {
      const held = bearer(request);
      if (held !== "valid") {
        log.refused += 1;
        say(
          `T3 Code stand-in: refused an MCP request (${held === "none" ? "no token" : "a token it doesn't hold"})`,
        );
        const challenge = [
          `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          ...(held === "invalid" ? ['error="invalid_token"'] : []),
        ].join(", ");
        return json(
          response,
          401,
          {
            error: "invalid_mcp_credential",
            message: "A valid T3 Code MCP credential is required.",
          },
          { "www-authenticate": `Bearer ${challenge}` },
        );
      }
      if (request.method !== "POST") return send(response, 405, "", { allow: "POST" });
      log.served += 1;
      const message = JSON.parse(await bodyOf(request)) as {
        id?: number | string;
        method?: string;
        params?: Record<string, unknown>;
      };
      if (message.method === "tools/call") {
        log.calls.push(String(message.params?.name));
      }
      const out = tools.handle(message);
      if (!out) return send(response, 202, "");
      return json(response, 200, out);
    }
    if (request.method === "GET" && path === "/stand-in/log") return json(response, 200, log);
    if (request.method === "POST" && path === "/stand-in/revoke") {
      tokens.clear();
      say("T3 Code stand-in: every sign-in withdrawn");
      return send(response, 200, "");
    }
    return send(response, 404, "");
  }

  return {
    log,
    handle,
    /** Withdraw every token, as a revocation in T3 Code's Settings › Sharing & access would. */
    revokeAll: () => tokens.clear(),
    setOrigin: (value: string) => {
      origin = value;
    },
  };
}

/**
 * The stand-in's port for the instance whose scripted model listens on `providerPort`: the one of
 * its own block, or an error. Never T3 Code's own port, whatever the environment asks for.
 */
export function standInPort(requested: string, providerPort: number): number {
  const own = providerPort - PROVIDER_PORT_OFFSET + T3_CODE_PORT_OFFSET;
  if (!isNamedInstancePort(providerPort) || !isNamedInstancePort(own) || Number(requested) !== own)
    throw new Error(
      `T3 Code's stand-in listens only on its instance's own port, not ${JSON.stringify(requested)}`,
    );
  return own;
}

/** Start the stand-in on a loopback port: 0 (any free one) or a named instance's. */
export async function startT3CodeHttp(
  port = 0,
  say?: (line: string) => void,
): Promise<{
  url: string;
  origin: string;
  log: T3HttpLog;
  revokeAll: () => void;
  close: () => Promise<void>;
}> {
  if (port !== 0 && !isNamedInstancePort(port))
    throw new Error(`T3 Code's stand-in listens only on an instance's own port, not ${port}`);
  const standIn = createT3CodeHttp(say);
  const server: Server = createServer((request, response) => {
    standIn.handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  standIn.setOrigin(origin);
  return {
    url: `${origin}/mcp`,
    origin,
    log: standIn.log,
    revokeAll: standIn.revokeAll,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
