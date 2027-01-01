// The listener's calls to Discord with the bot login: those of `ListenerCall`, the one that says
// where the gateway is, and the one that says which role in a server is the app's. Each post is built
// here from its words and its button alone, so whatever asks for one can't make it notify anyone, show
// a preview or carry anything else.
import type { ChatSendFailure } from "@clawtrate/core";
import { DISCORD_API, DISCORD_TIMEOUT_MS, opensClawtrate, quiet } from "../discord.ts";
import { postFile } from "../files.ts";
import { MINUTE } from "../room.ts";
import { record, type CallAnswer } from "../slack.ts";
import { LINES } from "../words.ts";
import type { Button, ListenerCall } from "./protocol.ts";

/** Discord asks every app to say who it is this way. */
const AGENT = "DiscordBot (https://clawtrate.dev, 1)";
/** A quiet thread leaves the list of channels after a day. */
const THREAD_MINUTES = 1_440;
/** Discord's own word for "this message has a thread": one asked for before may have been made. */
const HAS_THREAD = 160_004;

const HOUR = 3_600_000;
const MAX_TOLD = 10_000;

const FAILURES: Record<number, ChatSendFailure> = {
  400: "refused",
  401: "refused",
  403: "permission-missing",
  404: "place-gone",
  413: "too-long",
};

const buttonOf = (button: Button, origin: string) =>
  button.press === "open"
    ? opensClawtrate(origin, button.linkBot)
    : {
        type: 1,
        components: [
          {
            type: 2,
            style: button.press === "stop" ? 2 : 1,
            label: LINES[button.press](),
            custom_id: `${button.press} ${button.id}`,
          },
        ],
      };

function requestOf(call: PlainCall, origin: string): [method: string, path: string, body?: object] {
  const bodyOf = (content: string, button?: Button) => ({
    ...quiet(content),
    components: button ? [buttonOf(button, origin)] : [],
  });
  if (call.call === "server") return ["GET", `/guilds/${call.server}`];
  const messages = `/channels/${call.channel}/messages`;
  switch (call.call) {
    case "thread": {
      const body = { name: call.name, auto_archive_duration: THREAD_MINUTES };
      return ["POST", `${messages}/${call.message}/threads`, body];
    }
    case "post": {
      const { content, button, nonce } = call;
      const once = nonce !== undefined && { nonce, enforce_nonce: true };
      return ["POST", messages, { ...bodyOf(content, button), ...once }];
    }
    case "edit":
      return ["PATCH", `${messages}/${call.message}`, bodyOf(call.content, call.button)];
    case "remove":
      return ["DELETE", `${messages}/${call.message}`];
  }
}

/** Every call but the one that brings a file. */
type PlainCall = Exclude<ListenerCall, { call: "file" }>;

/** Where to connect, and how many new sessions Discord still allows and for how long not. */
export interface GatewayAddress {
  url: string;
  remaining: number;
  resetAfterMs: number;
}
export interface Posts {
  expire(at: number): void;
  call(call: ListenerCall, file?: ReadableStream<Uint8Array>): Promise<CallAnswer>;
  /** "refused" when Discord doesn't take the login, null when it can't say now. */
  gateway(): Promise<GatewayAddress | "refused" | null>;
  /** The role Discord made for the app in a server; null where it made none, or can't say now. */
  ownRole(server: string, me: string): Promise<string | null>;
}

export function createPosts(given: {
  login: string;
  /** The service's own address. */
  origin: string;
  fetch: typeof fetch;
  now: () => number;
  /** Discord doesn't take the login any more. */
  refused?: () => void;
}): Posts {
  const { login, now, origin } = given;
  /** Until when Discord wants no more calls of one kind in one channel, or at all. */
  const rests = new Map<string, number>();
  /** Who read a line that comes once an hour, and until when that is enough. */
  const told = new Map<string, number>();
  const expire = (at: number) => {
    for (const [one, until] of told) if (until <= at) told.delete(one);
  };
  /** The app's role in each server where someone named one, and until when that is good. */
  const roles = new Map<string, { id: Promise<string | null>; until: number }>();
  // Discord blocks a machine that goes on asking with a login it refused.
  let refused = false;
  const taken = (response: Response): Response => {
    if (response.status === 401) {
      refused = true;
      given.refused?.();
    }
    return response;
  };

  const ask = async (method: string, path: string, body?: object): Promise<Response | null> => {
    try {
      return taken(
        await given.fetch(`${DISCORD_API}${path}`, {
          method,
          headers: {
            authorization: `Bot ${login}`,
            "user-agent": AGENT,
            ...(body && { "content-type": "application/json" }),
          },
          ...(body && { body: JSON.stringify(body) }),
          redirect: "manual",
          signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
        }),
      );
    } catch {
      return null;
    }
  };
  const read = async (response: Response) => {
    try {
      return record(await response.json());
    } catch {
      return null;
    }
  };

  /** Discord wants no more calls of this kind for now, or none at all. Gives how long. */
  const rested = (headers: Headers, kind: string): number => {
    const ms = Math.ceil((Number(headers.get("retry-after")) || 1) * 1_000);
    rests.set(headers.get("x-ratelimit-global") === "true" ? "all" : kind, now() + ms);
    return ms;
  };
  /** A server's roles, or for how long not to ask again as Discord can't say now. */
  const rolesOf = async (server: string): Promise<unknown[] | number> => {
    const rest = (rests.get("all") ?? 0) - now();
    const response = refused || rest > 0 ? null : await ask("GET", `/guilds/${server}/roles`);
    const all: unknown = await response?.json().catch(() => null);
    if (response?.status === 200 && Array.isArray(all)) return all;
    const ms = response?.status === 429 ? rested(response.headers, `roles ${server}`) : rest;
    return Math.max(ms, MINUTE);
  };

  return {
    expire,
    ownRole(server, me) {
      for (const [one, { until }] of roles) if (until <= now()) roles.delete(one);
      const known = roles.get(server);
      if (known) return known.id;
      const id = rolesOf(server).then((all) => {
        if (typeof all === "number") {
          made.until = now() + all;
          return null;
        }
        const own = all.map(record).find((one) => record(one?.tags)?.bot_id === me)?.id;
        return typeof own === "string" ? own : null;
      });
      const made = { id, until: now() + HOUR };
      roles.set(server, made);
      return id;
    },
    async gateway() {
      const response = refused ? null : await ask("GET", "/gateway/bot");
      if (refused) return "refused";
      const said = response?.status === 200 ? await read(response) : null;
      const limit = record(said?.session_start_limit);
      if (typeof said?.url !== "string" || !limit) return null;
      const { remaining, reset_after } = limit;
      return {
        url: said.url,
        remaining: Number(remaining) || 0,
        resetAfterMs: Number(reset_after) || 0,
      };
    },
    async call(call, file) {
      if (refused) return { ok: false, why: "refused" };
      const kind = `${call.call} ${call.call === "server" ? call.server : call.channel}`;
      const hourly = call.call === "post" ? call.hourly : undefined;
      for (const [one, until] of rests) if (until <= now()) rests.delete(one);
      const rest = Math.max(rests.get("all") ?? 0, rests.get(kind) ?? 0) - now();
      if (rest > 0) return { ok: false, why: "slow-down", retryAfterMs: rest };
      if (hourly !== undefined) {
        expire(now());
        if (told.has(hourly) || told.size >= MAX_TOLD) return { ok: false, why: "refused" };
        told.set(hourly, now() + HOUR);
      }
      if (call.call === "file") {
        if (!file) return { ok: false, why: "refused" };
        const url = `${DISCORD_API}/channels/${call.channel}/messages`;
        const payload = { ...quiet(""), attachments: [{ id: 0, filename: call.name }] };
        const send: typeof fetch = async (to, init) =>
          taken(
            await given.fetch(to, {
              ...init,
              headers: {
                ...(init?.headers as Record<string, string>),
                authorization: `Bot ${login}`,
                "user-agent": AGENT,
              },
            }),
          );
        const target = { url, payload: JSON.stringify(payload) };
        const came = await postFile(send, target, call.name, file, call.size);
        // There is no address here that could be over, so what is gone is the place.
        if (came.ok !== false || came.why !== "too-late") return came;
        return { ok: false, why: "place-gone" };
      }
      const response = await ask(...requestOf(call, origin));
      if (!response) return { ok: null };
      const { headers, status } = response;
      if (headers.get("x-ratelimit-remaining") === "0")
        rests.set(kind, now() + (Number(headers.get("x-ratelimit-reset-after")) || 0) * 1_000);
      if (status === 429) {
        await response.body?.cancel().catch(() => {});
        if (hourly !== undefined) told.delete(hourly);
        return { ok: false, why: "slow-down", retryAfterMs: rested(headers, kind) };
      }
      if (status === 204) return { ok: true, value: {} };
      if (status === 200 || status === 201) {
        // It is there, whether or not its id can be read.
        const { id, name } = (await read(response)) ?? {};
        return { ok: true, value: call.call === "server" ? { name } : { id } };
      }
      if (status === 400 && call.call === "thread" && (await read(response))?.code === HAS_THREAD)
        // It exists, but Discord hasn't said we opened it.
        return { ok: true, value: {} };
      await response.body?.cancel().catch(() => {});
      const why = FAILURES[status];
      return why ? { ok: false, why } : { ok: null };
    },
  };
}
