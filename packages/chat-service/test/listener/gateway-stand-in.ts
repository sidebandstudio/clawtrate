// A stand-in for Discord as the listener meets it: the gateway over a real socket, and the calls
// made with the bot login. It keeps what it sent, so a session can be resumed, and it can drop the
// connection, refuse a session, answer late or not at all. It refuses every call it doesn't know.
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket as Socket } from "ws";

export const LOGIN = "canary-stand-in-login";
export const ME = "900000000000000009";
export const HOST = "wss://gateway.discord.gg";
export const AGAIN = "wss://again.discord.gg";

export interface Asked {
  call: string;
  body: Record<string, unknown>;
}
export interface Shown {
  id: string;
  channel: string;
  body: Record<string, unknown>;
}

export async function createGatewayStandIn() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const said: { op: number; d: Record<string, unknown> | number | null; url: string }[] = [];
  const asked: Asked[] = [];
  const files: { channel: string; name: string; size: number; sum: number }[] = [];
  /** What stands in each channel now. */
  const shown = new Map<string, Shown>();
  /** What becomes of the next calls, null for the usual. A promise holds the answer until it ends. */
  const next: (Response | "drop" | "taken-and-gone" | Promise<unknown> | null)[] = [];
  /** The message each nonce made, by its channel. */
  const nonces = new Map<string, string>();
  /** The roles of each server, or what Discord says instead of them. */
  const roles = new Map<string, { id: string; tags?: { bot_id: string } }[] | Response>();
  /** What each server the app was added to is called, or what Discord says instead. */
  const names = new Map<string, unknown>();
  let log: { s: number; t: string; d: object }[] = [];
  let session = 0;
  let seq = 0;
  let ids = 1_000;
  /** The listener's: the last one that signed in. Anything can connect to a port of this computer. */
  let socket: Socket | null = null;
  const control = {
    heartbeatMs: 45_000,
    acks: true,
    resumes: true,
    /** Whether a session that comes back is sent what it missed at once, or by `replay`. */
    replays: true,
    /** Nobody answers any more where a session is to be resumed. */
    gone: false,
    /** Closes the next connection with this, at once after it said who it is. */
    closeNext: [] as number[],
    /** Sent in place of an answer to the next sign-in. */
    limit: { total: 1_000, remaining: 1_000, reset_after: 0, max_concurrency: 1 },
    status: 200,
  };

  const send = (frame: object) => socket?.send(JSON.stringify(frame));
  let missed: typeof log = [];
  /** Sends the first so many of what a session missed, or all that is left and that it was all. */
  const replay = (count = Infinity) => {
    for (const one of missed.splice(0, count)) send({ op: 0, ...one });
    if (count === Infinity) send({ op: 0, t: "RESUMED", s: (seq += 1), d: {} });
  };
  server.on("connection", (made, request) => {
    made.on("error", () => {});
    made.send(JSON.stringify({ op: 10, d: { heartbeat_interval: control.heartbeatMs } }));
    made.on("message", (data) => {
      const frame = JSON.parse(data.toString()) as (typeof said)[number];
      said.push({ ...frame, url: request.url ?? "" });
      if (frame.op === 1 && control.acks) made.send(JSON.stringify({ op: 11 }));
      if (frame.op !== 2 && frame.op !== 6) return;
      const code = control.closeNext.shift();
      if (code !== undefined) return code === 0 ? made.terminate() : made.close(code);
      const given = frame.d as Record<string, unknown>;
      if (given.token !== LOGIN) return made.close(4004);
      socket = made;
      if (frame.op === 2) {
        session += 1;
        seq = 1;
        log = [];
        const user = { id: ME, username: "canary-app" };
        const d = { session_id: `session-${session}`, resume_gateway_url: AGAIN, user, guilds: [] };
        return made.send(JSON.stringify({ op: 0, t: "READY", s: seq, d }));
      }
      if (!control.resumes || given.session_id !== `session-${session}`)
        return made.send(JSON.stringify({ op: 9, d: false }));
      missed = log.filter((one) => one.s > Number(given.seq));
      if (control.replays) replay();
    });
  });

  const fetch = async (url: URL, init: RequestInit): Promise<Response> => {
    const { method = "GET" } = init;
    const path = url.pathname.replace("/api/v10", "");
    if (new Headers(init.headers).get("authorization") !== `Bot ${LOGIN}`)
      return new Response("{}", { status: 401 });
    if (`${method} ${path}` === "GET /gateway/bot")
      return control.status === 200
        ? Response.json({ url: HOST, shards: 1, session_start_limit: control.limit })
        : new Response("{}", { status: control.status });
    const [, guild] = /^\/guilds\/(\d+)\/roles$/.exec(path) ?? [];
    if (method === "GET" && guild) {
      asked.push({ call: `GET ${path}`, body: {} });
      const all = roles.get(guild) ?? [];
      return all instanceof Response ? all.clone() : Response.json(all);
    }
    const [, server] = /^\/guilds\/(\d+)$/.exec(path) ?? [];
    if (method === "GET" && server) {
      asked.push({ call: `GET ${path}`, body: {} });
      if (!names.has(server)) return Response.json({ code: 10_004 }, { status: 404 });
      const name = await names.get(server);
      return name instanceof Response ? name.clone() : Response.json({ id: server, name });
    }
    if (init.body instanceof ReadableStream) {
      const form = await new Response(init.body, { headers: init.headers! }).formData();
      const file = form.get("files[0]") as File;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sum = bytes.reduce((all, one) => all + one, 0);
      files.push({ channel: path.split("/")[2]!, name: file.name, size: file.size, sum });
      return Response.json({ id: String((ids += 1)) });
    }
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const turn = next.shift();
    if (turn instanceof Response) return turn;
    if (turn === "drop") throw new TypeError("fetch failed");
    asked.push({ call: `${method} ${path}`, body });
    const [, channel, message, rest] =
      /^\/channels\/(\d+)\/messages(?:\/(\d+)(\/threads)?)?$/.exec(path) ?? [];
    const answer = (): Response => {
      if (method === "POST" && channel && !message) {
        const { nonce, enforce_nonce, ...said } = body;
        if (nonce !== undefined && (typeof nonce !== "string" || nonce.length > 25))
          return new Response("{}", { status: 400 });
        const known = enforce_nonce === true ? nonces.get(`${channel} ${nonce}`) : undefined;
        if (known) return Response.json({ ...shown.get(known)?.body, id: known });
        const id = String((ids += 1));
        if (nonce !== undefined) nonces.set(`${channel} ${nonce}`, id);
        shown.set(id, { id, channel, body: said });
        return Response.json({ id, channel_id: channel, ...body });
      }
      if (method === "POST" && message && rest)
        return Response.json({ id: message, parent_id: channel }, { status: 201 });
      const there = message && !rest && shown.get(message);
      if (!channel || !message || rest) throw new TypeError("Nothing else may be called.");
      if (!there) return new Response("{}", { status: 404 });
      if (method === "PATCH") {
        shown.set(message, { id: message, channel, body });
        return Response.json({ id: message });
      }
      if (method !== "DELETE") throw new TypeError("Nothing else may be called.");
      shown.delete(message);
      return new Response(null, { status: 204 });
    };
    const made = answer();
    if (turn === "taken-and-gone") throw new TypeError("fetch failed");
    await turn;
    return made;
  };

  return {
    port,
    control,
    said,
    asked,
    files,
    shown,
    roles,
    names,
    next,
    /** A few minutes went by, after which Discord knows no nonce again. */
    forgets: () => nonces.clear(),
    fetch,
    /** The texts that stand in a channel or thread, oldest first. */
    texts: (channel: string) =>
      [...shown.values()].filter((one) => one.channel === channel).map(({ body }) => body.content),
    send,
    replay,
    /** Something happened there. It is kept for a session that comes back. */
    happen(t: string, d: object) {
      const one = { s: (seq += 1), t, d };
      log.push(one);
      send({ op: 0, ...one });
      return one;
    },
    repeat: (one: { s: number; t: string; d: object }) => send({ op: 0, ...one }),
    /** Cuts the connection: with a code of Discord's, or without a word. */
    cut: (code?: number) => (code === undefined ? socket?.terminate() : socket?.close(code)),
    get connected() {
      return socket?.readyState === 1;
    },
    async close() {
      for (const one of server.clients) one.terminate();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
export type GatewayStandIn = Awaited<ReturnType<typeof createGatewayStandIn>>;
