// Stand-ins for Slack and for an engine. Slack's refuses any method it doesn't know, keeps what it
// was asked to post, and can be slow, silent or busy. Nothing here reaches a real service.
import { createHmac, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  chatEngineId,
  chatEnginePath,
  chatSignInText,
  type ChatAnswer,
  type ChatDelivery,
  type ChatFromService,
  type ChatGot,
  type ChatReady,
} from "@clawtrate/core";
import { WebSocket } from "ws";

export const SIGNING_SECRET = "stand-in-signing-secret";
export const BOT = "U0BOT";

export interface Posted {
  method: string;
  body: Record<string, unknown>;
  token: string;
  at: number;
  /** What it was told, and the address of an answer to a press or an "Ask". */
  answer?: Record<string, unknown>;
  address?: string;
}
/** A message in a channel, as Slack gives it to a read. */
export interface Written {
  ts: string;
  thread_ts?: string;
  user?: string | undefined;
  text: string;
  [more: string]: unknown;
}
/** What Slack does with the next call of a method: its answer, or something worse than one. */
export type Turn =
  | { answer: Record<string, unknown> }
  | { status: number; headers?: Record<string, string> }
  /** Taken, and the connection is gone before the answer. */
  | { drop: true };

export interface Carried {
  method: string;
  path: string;
  authorization: string | null;
  size: number;
}
/** Reads a body piece by piece and keeps none of it. */
async function count(body: unknown, read?: (size: number) => unknown): Promise<number> {
  let size = 0;
  for await (const piece of body as AsyncIterable<Uint8Array>) {
    size += piece.byteLength;
    await read?.(size);
  }
  return size;
}

export function createDiscordStandIn() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const calls: { call: string; body: Record<string, unknown>; at: number; token?: string }[] = [];
  const next: Response[] = [];
  const held = new Map<string, Promise<void>>();
  const people = new Map<string, { id: string; global_name: string }>();
  const bearers = new Map<string, string>();
  const files: { name: string; size: number }[] = [];
  /** What a file someone sent is served as, in place of the usual few bytes. */
  const at: { served: (() => Response) | null } = { served: null };
  const fetch = async (url: URL, init: RequestInit): Promise<Response> => {
    const { method = "GET" } = init;
    if (url.origin === "https://cdn.discordapp.com")
      return at.served?.() ?? new Response("a picture");
    const path = url.pathname
      .replace("/api/v10", "")
      .replace(/^(\/webhooks\/[^/]+)\/[^/]+/, "$1/T");
    const call = `${method} ${path}`;
    const headers = new Headers(init.headers);
    const type = headers.get("content-type") ?? "";
    let body: Record<string, unknown> = {};
    if (type.startsWith("application/json")) body = JSON.parse(String(init.body));
    else if (type.startsWith("application/x-www-form-urlencoded"))
      body = Object.fromEntries(new URLSearchParams(String(init.body)));
    else if (type.startsWith("multipart/form-data")) {
      const form = await new Response(init.body as ReadableStream, { headers }).formData();
      body = JSON.parse(String(form.get("payload_json")));
      const file = form.get("files[0]") as File;
      files.push({ name: file.name, size: file.size });
    }
    const token = /^\/api\/v10\/webhooks\/[^/]+\/([^/]+)/.exec(url.pathname)?.[1];
    calls.push({ call, body, at: performance.now(), ...(token && { token }) });
    await held.get(call);
    const turn = next.shift();
    if (turn) return turn;
    if (call === "POST /oauth2/token") {
      const code = String(body.code);
      if (!people.has(code)) return new Response("{}", { status: 400 });
      bearers.set(`bearer-${code}`, code);
      return Response.json({
        access_token: `bearer-${code}`,
        refresh_token: `renews-${code}`,
        scope: "identify",
      });
    }
    if (call === "GET /users/@me")
      return Response.json(
        people.get(bearers.get(headers.get("authorization")!.replace("Bearer ", ""))!),
      );
    if (/^(PATCH|DELETE) \/webhooks\/[^/]+\/T\/messages\/@original$/.test(call))
      return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ id: "1" });
    if (/^POST \/webhooks\/[^/]+\/T$/.test(call)) return Response.json({ id: "2" });
    throw new TypeError("Nothing else may be called.");
  };
  return {
    publicKey: Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url").toString("hex"),
    calls,
    next,
    /** Takes these calls and answers none of them until the function it returns is called. */
    hold(call: string): () => void {
      let release = () => {};
      held.set(call, new Promise((resolve) => (release = resolve)));
      return () => {
        held.delete(call);
        release();
      };
    },
    people,
    files,
    at,
    fetch,
    request(path: string, value: object, now: number, key = privateKey) {
      const body = JSON.stringify(value);
      const timestamp = String(Math.floor(now / 1000));
      const signature = sign(null, Buffer.from(timestamp + body), key).toString("hex");
      return {
        path,
        init: {
          method: "POST",
          body,
          headers: { "x-signature-ed25519": signature, "x-signature-timestamp": timestamp },
        },
      };
    },
  };
}

export function createSlackStandIn(discord?: (url: URL, init: RequestInit) => Promise<Response>) {
  const calls: Posted[] = [];
  const turns = new Map<string, Turn[]>();
  const codes = new Map<
    string,
    {
      team: string;
      name: string;
      user: string;
      token: string;
      organization?: boolean;
      /** What was allowed, when that isn't everything. */
      scope?: string;
    }
  >();
  /** Every channel Slack lists for the app, and what was written there. */
  const channels = new Map<string, { name: string; is_private?: true; is_archived?: true }>();
  const written = new Map<string, Written[]>();
  const unknown: string[] = [];
  /** The calls it turned away with nothing done. */
  const refused: string[] = [];
  /** Where the app is: a channel it was added to, or a conversation someone began with it. */
  const joined = new Set<string>();
  const held = new Map<string, Promise<void>>();
  const carried: Carried[] = [];
  const served = new Map<string, () => Response>();
  /** Called with all it has read of an upload so far. Slack reads on once this is done. */
  /** Whether a window opens. Where it doesn't, a message is asked about as it is. */
  const windows = { open: false };
  const reading: { each?: (size: number) => unknown } = {};
  let uploads = 0;
  let ts = 1_800_000_000;

  const answers: Record<string, (call: Posted) => Record<string, unknown>> = {
    "oauth.v2.access": ({ body }) => {
      const found = codes.get(String(body.code));
      if (!found) return { ok: false, error: "invalid_code" };
      codes.delete(String(body.code));
      return {
        ok: true,
        access_token: found.token,
        token_type: "bot",
        bot_user_id: BOT,
        app_id: "A0CLAWTRATE",
        team: { id: found.team, name: found.name },
        authed_user: { id: found.user },
        scope: found.scope ?? "app_mentions:read,chat:write,channels:history,channels:read",
        is_enterprise_install: found.organization === true,
      };
    },
    "auth.revoke": () => ({ ok: true, revoked: true }),
    "chat.postMessage": ({ body }) => {
      const channel = String(body.channel).replace(/^U/, "D");
      if (channel !== body.channel) joined.add(channel);
      return { ok: true, channel, ts: `${(ts += 1)}.000100` };
    },
    "chat.postEphemeral": () => ({ ok: true, message_ts: `${(ts += 1)}.000100` }),
    "chat.delete": () => ({ ok: true }),
    "agents.sessions.setStatus": ({ body }) => ({ ok: true, status: body.status }),
    "chat.update": () => ({ ok: true }),
    "views.open": () =>
      windows.open ? { ok: true, view: {} } : { ok: false, error: "expired_trigger_id" },
    "files.info": ({ body }) => {
      const id = String(body.file);
      return {
        ok: true,
        file: {
          id,
          name: `${id}.pdf`,
          permalink: `https://team.slack.com/files/U0BOT/${id}/${id}.pdf`,
          url_private_download: `https://files.slack.com/files-pri/T-${id}/download/${id}.pdf`,
        },
      };
    },
    "files.getUploadURLExternal": () => {
      const id = `F0UP${(uploads += 1)}`;
      return { ok: true, file_id: id, upload_url: `https://files.slack.com/upload/v1/${id}` };
    },
    "files.completeUploadExternal": ({ body }) => ({ ok: true, files: body.files }),
    respond: () => ({ ok: true }),
    // One on each page, so that a second page is asked for.
    "users.conversations": ({ body }) => {
      const listed = [...channels].filter(([, { is_private }]) => !is_private);
      const at = Number(body.cursor ?? 0);
      return {
        ok: true,
        channels: listed.slice(at, at + 1).map(([id, one]) => ({ id, ...one })),
        response_metadata: { next_cursor: at + 1 < listed.length ? String(at + 1) : "" },
      };
    },
    "conversations.history": ({ body }) => {
      const all = asked(body).filter(({ thread_ts, ts }) => (thread_ts ?? ts) === ts);
      return part(all.toReversed(), body);
    },
    "conversations.replies": ({ body }) => {
      const [first, ...replies] = (written.get(String(body.channel)) ?? []).filter(
        ({ thread_ts, ts }) => (thread_ts ?? ts) === body.ts,
      );
      if (!first) return { ok: false, error: "thread_not_found" };
      return part([first, ...replies.filter((one) => asked(body).includes(one))], body);
    },
  };
  /** Slack leaves out the message `latest` itself names. */
  const asked = ({ channel, latest, oldest = "0" }: Record<string, unknown>) =>
    (written.get(String(channel)) ?? []).filter(
      ({ ts }) => ts < String(latest) && ts > String(oldest),
    );
  const part = (all: Written[], { limit }: Record<string, unknown>) => ({
    ok: true,
    messages: all.slice(0, Number(limit)),
    has_more: all.length > Number(limit),
  });

  const take = async (method: string, init: RequestInit, address?: string): Promise<Response> => {
    const known = answers[method];
    if (!known) {
      unknown.push(method);
      return Response.json({ ok: false, error: "unknown_method" });
    }
    const headers = new Headers(init.headers);
    const text = String(init.body);
    const body = headers.get("content-type")?.startsWith("application/json")
      ? (JSON.parse(text) as Record<string, unknown>)
      : Object.fromEntries(new URLSearchParams(text));
    const call: Posted = {
      method,
      body,
      token: headers.get("authorization") ?? "",
      at: performance.now(),
      ...(address !== undefined && { address }),
    };
    const turn = turns.get(method)?.shift();
    if (turn && "status" in turn) {
      refused.push(method);
      return new Response(null, { status: turn.status, headers: turn.headers ?? {} });
    }
    const channel = body.channel ?? body.channel_id;
    if (typeof channel === "string" && !channel.startsWith("U") && !joined.has(channel)) {
      refused.push(method);
      return Response.json({ ok: false, error: "channel_not_found" });
    }
    calls.push(call);
    if (turn && "drop" in turn) throw new TypeError("fetch failed");
    const holding =
      held.get(method) ??
      (method === "chat.postMessage" ? held.get(String(body.thread_ts)) : undefined);
    if (holding) {
      const given = Promise.withResolvers<never>();
      init.signal?.addEventListener("abort", () => given.reject(new Error("Given up.")));
      await Promise.race([holding, given.promise]);
    }
    call.answer = turn && "answer" in turn ? turn.answer : known(call);
    return Response.json(call.answer);
  };

  return {
    channels,
    windows,
    written,
    calls,
    unknown,
    refused,
    joined,
    codes,
    /** Every file that came or went, and what is served in place of the usual five bytes. */
    carried,
    served,
    reading,
    /**
     * Takes posts in this thread, or with "undefined" those in none, and answers none of them until
     * the function it returns is called. The name of a method does the same for every call of it.
     */
    hold(thread: string): () => void {
      let release = () => {};
      held.set(thread, new Promise((resolve) => (release = resolve)));
      return () => {
        held.delete(thread);
        release();
      };
    },
    next: (method: string, ...given: Turn[]) =>
      void turns.set(method, [...(turns.get(method) ?? []), ...given]),
    of: (method: string) => calls.filter((call) => call.method === method),
    fetch: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      if (url.origin === "https://slack.com" && url.pathname.startsWith("/api/"))
        return take(url.pathname.slice("/api/".length), init);
      if (url.origin === "https://hooks.slack.com") return take("respond", init, url.href);
      if (url.origin === "https://files.slack.com") {
        const authorization = new Headers(init.headers).get("authorization");
        const { method = "GET" } = init;
        const size = method === "POST" ? await count(init.body, reading.each) : 0;
        carried.push({ method, path: url.pathname, authorization, size });
        return served.get(method)?.() ?? new Response(method === "GET" ? "hello" : "OK");
      }
      if (discord && ["https://discord.com", "https://cdn.discordapp.com"].includes(url.origin))
        return discord(url, init);
      unknown.push(url.origin);
      throw new TypeError("Nothing else may be called.");
    }) as typeof fetch,
  };
}

export function slackRequest(
  path: "/slack/events" | "/slack/actions",
  value: object,
  now: number,
  secret = SIGNING_SECRET,
): { path: string; init: RequestInit } {
  const json = JSON.stringify(value);
  const body = path === "/slack/events" ? json : new URLSearchParams({ payload: json }).toString();
  const timestamp = String(Math.floor(now / 1000));
  const signature = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
  return {
    path,
    init: {
      method: "POST",
      body,
      headers: { "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
    },
  };
}

export interface StandInEngine {
  id: string;
  ready: ChatReady;
  frames: ChatFromService[];
  deliveries: ChatDelivery[];
  closed: Promise<number>;
  socket: WebSocket;
  call(body: Record<string, unknown>): Promise<ChatAnswer>;
  send(frame: object | string): void;
  /** Resolves with the first frame that matches, one that already came included. */
  seen<T extends ChatFromService["t"]>(
    t: T,
    match?: (frame: Extract<ChatFromService, { t: T }>) => boolean,
  ): Promise<Extract<ChatFromService, { t: T }>>;
}
export interface EngineKey {
  id: string;
  key: string;
  privateKey: KeyObject;
}
export function engineKey(): EngineKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "jwk" }).x!;
  return { id: chatEngineId(key)!, key, privateKey };
}

export function connectEngine(
  port: number,
  own: EngineKey,
  options: {
    /** What it says to a delivery, or nothing at all. */
    got?: (delivery: ChatDelivery) => ChatGot["result"] | null;
    /** Its computer fell asleep: the connection stays, and nothing answers on it. */
    asleep?: () => boolean;
    /** The address it connects to, when that isn't its own. */
    as?: string;
    signature?: (text: string) => string;
    /** The version it speaks, when that isn't the service's. */
    protocol?: number;
  } = {},
): Promise<StandInEngine> {
  const { asleep = () => false, got = () => "running" as const } = options;
  const socket = new WebSocket(`ws://127.0.0.1:${port}${chatEnginePath(options.as ?? own.id)}`);
  const frames: ChatFromService[] = [];
  const waiting = new Set<() => void>();
  let calls = 0;
  const closed = new Promise<number>((resolve) => socket.on("close", (code) => resolve(code)));
  const engine: Omit<StandInEngine, "ready"> = {
    id: own.id,
    frames,
    get deliveries() {
      return frames.filter((frame): frame is ChatDelivery => frame.t === "event");
    },
    closed,
    socket,
    send: (frame) => socket.send(typeof frame === "string" ? frame : JSON.stringify(frame)),
    seen: (t, match = () => true) =>
      new Promise((resolve) => {
        const look = () => {
          const found = frames.find((frame) => frame.t === t && match(frame as never));
          if (!found) return;
          waiting.delete(look);
          resolve(found as never);
        };
        waiting.add(look);
        look();
      }),
    async call(body) {
      const id = `c${(calls += 1)}`;
      engine.send({ t: "call", id, ...body });
      return engine.seen("answer", (answer) => answer.id === id);
    },
  };
  return new Promise((resolve, reject) => {
    socket.on("error", reject);
    void closed.then((code) => reject(new Error(`closed ${code}`)));
    socket.on("message", (data) => {
      if (asleep()) return;
      const frame = JSON.parse(data.toString()) as ChatFromService;
      frames.push(frame);
      if (frame.t === "here") engine.send({ t: "here" });
      if (frame.t === "hello") {
        const { protocol = frame.protocol } = options;
        const text = chatSignInText(frame).replace(/\d+/, String(protocol));
        const signature =
          options.signature?.(text) ??
          sign(null, Buffer.from(text), own.privateKey).toString("base64url");
        engine.send({ t: "engine", protocol, key: own.key, signature });
      }
      if (frame.t === "ready") resolve(Object.assign(engine, { ready: frame }) as StandInEngine);
      if (frame.t === "event") {
        const result = got(frame);
        if (result) engine.send({ t: "got", linkId: frame.linkId, eventId: frame.eventId, result });
      }
      for (const look of [...waiting]) look();
    });
  });
}
