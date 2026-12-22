// The service free of any one host: a fetch-style handler over the rooms. It checks who sent a
// request on the raw bytes, hands it to the room it belongs to and answers. The engines' sockets
// are the host's (`engineIdOf`), since each host opens one in its own way.
import { fromBase64url, slackSigned } from "./crypto.ts";
import { minuteLimit, type Parts } from "./room.ts";
import { record, stableId } from "./slack.ts";
import { PAGES } from "./words.ts";

export { EngineRoom, type RoomSocket, type SocketState } from "./engine-room.ts";
export { InstallationRoom } from "./installation-room.ts";
export type * from "./room.ts";

/** The largest event Slack may send; none that carries a message comes near it. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** A signed request older than this is refused, as Slack asks. */
export const SIGNED_MS = 5 * 60_000;
const PAGES_A_MINUTE = 60;
const COOKIE = "__Host-clawtrate-link";

export type Handler = (request: Request, client: string) => Promise<Response>;

/** The engine a socket request is for, or null when it is no such request. */
export function engineIdOf(pathname: string): string | null {
  const id = /^\/engine\/([A-Za-z0-9_-]{43})$/.exec(pathname)?.[1];
  return id !== undefined && fromBase64url(id)?.length === 32 ? id : null;
}

async function readBody(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    pieces.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    body.set(piece, at);
    at += piece.byteLength;
  }
  return body;
}

const answer = (status: number, body?: string): Response =>
  new Response(body ?? null, { status, headers: { "cache-control": "no-store" } });

const escaped = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function page(
  status: number,
  words: { title: string; text: string; button?: string },
  link?: string,
): Response {
  const button =
    link && words.button ? `<a href="${escaped(link)}">${escaped(words.button)}</a>` : "";
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(words.title)}</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif}
main{max-width:26rem;padding:2rem;text-align:center}
h1{font-size:1.375rem;line-height:1.3;margin:0 0 .5rem}
p{margin:0 0 1.5rem;opacity:.75}
a{display:inline-block;padding:.75rem 1.25rem;border-radius:.625rem;background:CanvasText;color:Canvas;text-decoration:none;font-weight:600}
</style>
<main><h1>${escaped(words.title)}</h1><p>${escaped(words.text)}</p>${button}</main>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    },
  });
}

function cookieOf(request: Request): string | null {
  for (const part of request.headers.get("cookie")?.split(";") ?? []) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && value) return value;
  }
  return null;
}

export function createHandler(parts: Parts): Handler {
  const pages = minuteLimit(PAGES_A_MINUTE, parts.now);
  const { settings } = parts;

  const openLink = async (name: string, request: Request): Promise<Response> => {
    const engineId = name.split(".")[0]!;
    const found = await parts.engine(engineId).openLink(name, cookieOf(request));
    if (!found) return page(410, PAGES.over);
    return new Response(null, {
      status: 302,
      headers: {
        location: found.url,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "set-cookie": `${COOKIE}=${found.cookie}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`,
      },
    });
  };

  const back = async (url: URL, request: Request): Promise<Response> => {
    const [engineId, secret, state, more] = (url.searchParams.get("state") ?? "").split(".");
    const code = url.searchParams.get("code");
    if (!engineId || !engineIdOf(`/engine/${engineId}`) || !secret || !state || more !== undefined)
      return page(410, PAGES.over);
    const name = `${engineId}.${secret}`;
    const taken = await parts.engine(engineId).returned(name, {
      state,
      cookie: cookieOf(request),
      code: code && code.length <= 2048 ? code : null,
    });
    if (taken === null) return page(410, PAGES.over);
    if (taken === "refused") return page(200, PAGES.refused);
    const link = `clawtrate://chat-link?${new URLSearchParams({ request: name, code: taken.code })}`;
    return page(200, PAGES.back, link);
  };

  /** The raw body when Slack signed it, lately. */
  const fromSlack = async (request: Request): Promise<Uint8Array | null> => {
    const timestamp = request.headers.get("x-slack-request-timestamp") ?? "";
    const signature = request.headers.get("x-slack-signature") ?? "";
    if (!settings.slack || !/^\d{1,12}$/.test(timestamp)) return null;
    if (Math.abs(parts.now() - Number(timestamp) * 1000) > SIGNED_MS) return null;
    const body = await readBody(request);
    if (!body) return null;
    const { signingSecret } = settings.slack;
    return (await slackSigned(signingSecret, timestamp, body, signature)) ? body : null;
  };

  const slack = async (kind: "events" | "actions", request: Request): Promise<Response> => {
    const body = await fromSlack(request);
    if (!body) {
      parts.log("A request that Slack didn't sign was refused.");
      return answer(401);
    }
    let sent: Record<string, unknown> | null = null;
    try {
      const text = new TextDecoder().decode(body);
      sent = record(
        JSON.parse(kind === "events" ? text : (new URLSearchParams(text).get("payload") ?? "")),
      );
    } catch {
      // Answered below.
    }
    if (!sent) return answer(400);
    if (kind === "events" && sent.type === "url_verification")
      return typeof sent.challenge === "string" ? answer(200, sent.challenge) : answer(400);
    const workspace = stableId(kind === "events" ? sent.team_id : record(sent.team)?.id);
    // The room has taken it when this returns. Without that Slack sends it again.
    if (workspace) {
      const room = parts.installation(`slack:${workspace}`);
      await (kind === "events" ? room.slackEvent(sent) : room.slackAction(sent));
    }
    return answer(200);
  };

  return async (request, client) => {
    const url = new URL(request.url);
    const { pathname } = url;
    const { method } = request;
    try {
      if (pathname === "/slack/events" || pathname === "/slack/actions")
        return method === "POST"
          ? await slack(pathname === "/slack/events" ? "events" : "actions", request)
          : answer(405);
      const name = /^\/link\/([A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{1,64})$/.exec(pathname)?.[1];
      const returning = pathname === "/slack/return" || pathname === "/discord/return";
      if (name === undefined && !returning) return answer(404);
      if (method !== "GET") return answer(405);
      if (!pages(client)) return answer(429);
      return name !== undefined ? await openLink(name, request) : await back(url, request);
    } catch {
      parts.log("A request failed.");
      return answer(500);
    }
  };
}
