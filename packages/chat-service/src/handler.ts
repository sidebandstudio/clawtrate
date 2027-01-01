// The service free of any one host: a fetch-style handler over the rooms. It checks who sent a
// request on the raw bytes, hands it to the room it belongs to and answers. The engines' sockets
// are the host's (`engineIdOf`), since each host opens one in its own way.
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_PROTOCOL,
  CHAT_SERVER_PATH,
  chatEngineId,
  chatFilePath,
  chatFileText,
  OPEN_LINK,
  type ChatFileSend,
  type ChatSendOutcome,
} from "@clawtrate/core";
import { discordSigned, engineSigned, fromBase64url, slackSigned } from "./crypto.ts";
import { DiscordRoom } from "./discord-room.ts";
import { addToServer } from "./discord.ts";
import { takes } from "./engine-room.ts";
import { fileName, postFile, putFile, readFile } from "./files.ts";
import { outcome, type InstallationRoom } from "./installation-room.ts";
import {
  DAY,
  DISCORD_LINK_PATH,
  minuteLimit,
  SLACK_LINK_PATH,
  WAITING_PATH,
  type Parts,
  type RoomHost,
} from "./room.ts";
import { SlackRoom } from "./slack-room.ts";
import { DECLINED, NOT_ALLOWED, record, stableId } from "./slack.ts";
import { PAGES } from "./words.ts";

export { EngineRoom, type RoomSocket, type SocketState } from "./engine-room.ts";
export { Awake, DAY_REQUESTS, DayMeter, DayRoom, type DayPort } from "./day.ts";
export { ListenerRoom } from "./listener/listener-room.ts";
export type { InstallationRoom } from "./installation-room.ts";
export type * from "./room.ts";

/** Slack's by its workspace, Discord's by its person. */
export function createInstallationRoom(id: string, parts: Parts, host: RoomHost): InstallationRoom {
  return id.startsWith("discord:")
    ? new DiscordRoom(id, parts, host)
    : new SlackRoom(id, parts, host);
}

/** The largest event Slack may send; none that carries a message comes near it. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** A signed request older than this is refused, as Slack asks. */
export const SIGNED_MS = 5 * 60_000;
const PAGES_A_MINUTE = 60;
export const PAGES_A_DAY = 200;
export const FILES_A_MINUTE = 60;
export const FILES_A_DAY = 1_000;
const COOKIE = "__Host-clawtrate-link";

export type Handler = {
  (request: Request, client: string): Promise<Response>;
  expire(): void;
};

/**
 * Pages with a way into Clawtrate, for a button in Slack or Discord, which open only web addresses:
 * to where a bot is linked, and to the app alone. They say nothing of who asks.
 */
export const OPEN_PATH = SLACK_LINK_PATH;
const OPENS = new Map([
  [OPEN_PATH, { words: PAGES.open, address: "clawtrate://connections/slack" }],
  [DISCORD_LINK_PATH, { words: PAGES.open, address: "clawtrate://connections/discord" }],
  [WAITING_PATH, { words: PAGES.waiting, address: OPEN_LINK }],
]);

/** The engine a socket request is for, or null when it is no such request. */
export function engineIdOf(pathname: string): string | null {
  const id = /^\/engine\/([A-Za-z0-9_-]{43})$/.exec(pathname)?.[1];
  return id !== undefined && fromBase64url(id)?.length === 32 ? id : null;
}

/** Sockets one address may open: enough for an engine that keeps losing its connection. */
export const SOCKETS_A_MINUTE = 10;
export const SOCKETS_A_DAY = 500;
/** The last half of an IPv6 address is its network's to choose, so all of them count as one. */
export const networkOf = (client: string): string =>
  client.includes(":") ? client.split("::")[0]!.split(":").slice(0, 4).join(":") : client;
/** Asked before a socket reaches a room, so an invented engine costs nothing but this. */
export function createSocketLimit(now: () => number) {
  const minute = minuteLimit(SOCKETS_A_MINUTE, now);
  const day = minuteLimit(SOCKETS_A_DAY, now, DAY);
  const sockets = (network: string) => minute(network) && day(network);
  return Object.assign(sockets, {
    expire() {
      const at = now();
      minute.expire(at);
      day.expire(at);
    },
  });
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

function fileSend(value: string): ChatFileSend | null {
  try {
    const { sendId, at, threadId, eventId, reply } = record(JSON.parse(value)) ?? {};
    return typeof sendId === "string" &&
      typeof at === "number" &&
      typeof threadId === "string" &&
      (eventId === undefined || typeof eventId === "string") &&
      (reply === undefined || typeof reply === "string")
      ? {
          sendId,
          at,
          threadId,
          ...(eventId !== undefined && { eventId }),
          ...(reply !== undefined && { reply }),
        }
      : null;
  } catch {
    return null;
  }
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
  const pagesToday = minuteLimit(PAGES_A_DAY, parts.now, DAY);
  const files = minuteLimit(FILES_A_MINUTE, parts.now);
  const filesToday = minuteLimit(FILES_A_DAY, parts.now, DAY);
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
    const given = url.searchParams.get("code");
    const code = given && given.length <= 2048 ? given : null;
    if (!engineId || !engineIdOf(`/engine/${engineId}`) || !secret || !state || more !== undefined)
      return page(410, PAGES.over);
    const name = `${engineId}.${secret}`;
    const said = given ? null : url.searchParams.get("error");
    const no = said === NOT_ALLOWED ? "admin" : said === DECLINED ? "declined" : undefined;
    const taken = await parts.engine(engineId).returned(name, {
      state,
      cookie: cookieOf(request),
      code,
      ...(no && { no }),
    });
    if (taken === null) return page(410, PAGES.over);
    if (taken === "refused") return page(200, PAGES.refused);
    const link = `clawtrate://chat-link?${new URLSearchParams({ request: name, code: taken.code })}`;
    return page(
      200,
      no === "admin" ? PAGES.admin : code === null ? PAGES.refused : PAGES.back,
      link,
    );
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
      const full = await parts.day.full();
      if (kind === "events") await room.slackEvent(sent, full);
      else {
        const said = await room.slackAction(sent, full);
        if (said) return Response.json(said);
      }
    }
    return answer(200);
  };

  /** A command, a press or a removal, on Discord's own word. The engine checks a command again. */
  const discord = async (kind: "interactions" | "events", request: Request): Promise<Response> => {
    const signature = request.headers.get("x-signature-ed25519") ?? "";
    const timestamp = request.headers.get("x-signature-timestamp") ?? "";
    const fresh =
      /^\d{1,12}$/.test(timestamp) && Math.abs(parts.now() - Number(timestamp) * 1000) <= SIGNED_MS;
    const body = settings.discord && fresh ? await readBody(request) : null;
    const { publicKey } = settings.discord ?? {};
    if (
      !body ||
      publicKey === undefined ||
      !(await discordSigned(publicKey, timestamp, body, signature))
    ) {
      parts.log("A request that Discord didn't sign was refused.");
      return answer(401);
    }
    let raw: string;
    let sent: Record<string, unknown> | null;
    try {
      raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
      sent = record(JSON.parse(raw));
    } catch {
      return answer(400);
    }
    if (kind === "events") {
      const event = record(sent?.event);
      const user = stableId(record(record(event?.data)?.user)?.id);
      if (event?.type === "APPLICATION_DEAUTHORIZED" && user) {
        const at = Date.parse(String(event.timestamp)) || Number(timestamp) * 1000;
        await parts.installation(`discord:${user}`).removed(at);
      }
      return answer(204);
    }
    if (sent?.type === 1) return Response.json({ type: 1 });
    if (sent?.application_id !== settings.discord!.applicationId) return answer(400);
    const user = stableId((record(record(sent.member)?.user) ?? record(sent.user))?.id);
    const said =
      user &&
      (await parts
        .installation(`discord:${user}`)
        .discordInteraction(sent, { body: raw, signature, timestamp }, await parts.day.full()));
    return said ? Response.json(said) : answer(400);
  };

  /** A file for an engine or from one, on the engine's own signature. */
  const file = async (linkId: string, fileId: string | null, request: Request) => {
    const { headers } = request;
    const method = request.method as "GET" | "POST";
    const key = headers.get("x-clawtrate-key") ?? "";
    const at = Number(headers.get("x-clawtrate-at") ?? Number.NaN);
    const given = {
      name: headers.get("x-clawtrate-name") ?? "",
      size: headers.get("x-clawtrate-size") ?? "",
      send: headers.get("x-clawtrate-send") ?? "",
    };
    const engineId = chatEngineId(key);
    const path = chatFilePath(linkId, fileId ?? undefined);
    const version = headers.get("x-clawtrate-protocol") ?? "";
    const protocol = Number(version);
    const signed = chatFileText({ origin: settings.origin, method, path, at, ...given }, protocol);
    if (
      !engineId ||
      !/^[1-9]\d{0,8}$/.test(version) ||
      takes(protocol, parts.protocol ?? CHAT_PROTOCOL) !== "in" ||
      !(Math.abs(parts.now() - at) <= SIGNED_MS) ||
      !(await engineSigned(key, headers.get("x-clawtrate-signature") ?? "", signed))
    )
      return answer(401);
    if (!files(engineId) || !filesToday(engineId)) return answer(429);
    const engine = parts.engine(engineId);
    const id = await engine.fileOf(linkId, fileId);
    if (id === null) return answer(404);
    const room = parts.installation(id);
    if (fileId !== null) {
      const source = await room.fileSource(engineId, linkId, fileId);
      return (source && (await readFile(parts.fetch, source))) ?? answer(404);
    }
    const name = fileName(given.name);
    const size = Number(given.size);
    if (!name || !Number.isSafeInteger(size) || size < 1 || !request.body) return answer(400);
    if (!id.startsWith("discord:")) {
      const target = await room.fileTarget(engineId, linkId, name, size);
      if (!target) return answer(413);
      const there =
        (await putFile(parts.fetch, target.url, request.body, size)) &&
        (await room.fileArrived(engineId, linkId, target.id));
      return there ? Response.json({ id: target.id }) : answer(502);
    }
    const send = fileSend(given.send);
    if (send && send.reply === undefined) {
      const { threadId } = send;
      if (size > CHAT_FILE_MAX_BYTES.discord || !(await room.heardFile(engineId, linkId, threadId)))
        return answer(400);
      let came = await engine.beginFileSend(linkId, send);
      if (came === null) {
        came = outcome(
          await parts.listener.file(
            { installationId: id, engineId, linkId, threadId, name, size },
            request.body,
          ),
        );
        await engine.endFileSend(send, came);
        if (came.outcome !== "failed") await room.heardFileSent(engineId, linkId, threadId);
      }
      return Response.json(came);
    }
    if (!send) return answer(400);
    let came: ChatSendOutcome | null = await engine.beginFileSend(linkId, send);
    if (came === null) {
      // Only now: it takes away what stands there, and a file that may not go leaves that.
      const target = await room.discordFile(engineId, linkId, send, name, size);
      came = target
        ? outcome(await postFile(parts.fetch, target, name, request.body, size))
        : { outcome: "failed", why: "refused" };
      await engine.endFileSend(send, came);
      if (!target) return answer(400);
    }
    return Response.json(came);
  };

  const expire = () => {
    const at = parts.now();
    pages.expire(at);
    pagesToday.expire(at);
    files.expire(at);
    filesToday.expire(at);
  };
  const handle = async (request: Request, client: string) => {
    expire();
    const url = new URL(request.url);
    const { pathname } = url;
    const { method } = request;
    try {
      if (pathname === "/slack/events" || pathname === "/slack/actions")
        return method === "POST"
          ? await slack(pathname === "/slack/events" ? "events" : "actions", request)
          : answer(405);
      if (pathname === "/discord/interactions" || pathname === "/discord/events")
        return method === "POST"
          ? await discord(pathname === "/discord/interactions" ? "interactions" : "events", request)
          : answer(405);
      const [, linkId, fileId] =
        /^\/file\/([A-Za-z0-9_-]{1,64})(?:\/([A-Za-z0-9_-]{1,64}))?$/.exec(pathname) ?? [];
      if (linkId !== undefined)
        return method === (fileId === undefined ? "POST" : "GET")
          ? await file(linkId, fileId ?? null, request)
          : answer(405);
      const opens = OPENS.get(pathname);
      if (opens !== undefined) {
        if (method !== "GET") return answer(405);
        const open = page(200, opens.words, opens.address);
        // Whoever is linking right now goes on with that afterwards.
        open.headers.delete("set-cookie");
        return open;
      }
      if (pathname === CHAT_SERVER_PATH && settings.discord) {
        if (method !== "GET") return answer(405);
        const location = addToServer(settings.discord.applicationId);
        const headers = { location, "cache-control": "no-store", "referrer-policy": "no-referrer" };
        return new Response(null, { status: 302, headers });
      }
      const name = /^\/link\/([A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{1,64})$/.exec(pathname)?.[1];
      const returning = pathname === "/slack/return" || pathname === "/discord/return";
      if (name === undefined && !returning) return answer(404);
      if (method !== "GET") return answer(405);
      const network = networkOf(client);
      if (!pages(network) || !pagesToday(network)) return answer(429);
      return name !== undefined ? await openLink(name, request) : await back(url, request);
    } catch {
      parts.log("A request failed.");
      return answer(500);
    }
  };
  return Object.assign(handle, { expire });
}
