// The listener's calls to Discord with the bot login: the four of `ListenerCall` and the one that
// says where the gateway is. Each post is built here from its words and its button alone, so
// whatever asks for one can't make it notify anyone, show a preview or carry anything else.
import type { ChatSendFailure } from "@clawtrate/core";
import { DISCORD_API, DISCORD_TIMEOUT_MS, quiet } from "../discord.ts";
import { record, type CallAnswer } from "../slack.ts";
import { LINES } from "../words.ts";
import type { Button, ListenerCall } from "./protocol.ts";

/** Discord asks every app to say who it is this way. */
const AGENT = "DiscordBot (https://clawtrate.dev, 1)";
/** A quiet thread leaves the list of channels after a day. */
const THREAD_MINUTES = 1_440;
/** Discord's own word for "this message has a thread": one asked for before may have been made. */
const HAS_THREAD = 160_004;

const FAILURES: Record<number, ChatSendFailure> = {
  400: "refused",
  401: "refused",
  403: "permission-missing",
  404: "place-gone",
  413: "too-long",
};

const buttonOf = ({ press, id }: Button) => ({
  type: 1,
  components: [
    {
      type: 2,
      style: press === "stop" ? 2 : 1,
      label: LINES[press](),
      custom_id: `${press} ${id}`,
    },
  ],
});
const bodyOf = (content: string, button?: Button) => ({
  ...quiet(content),
  components: button ? [buttonOf(button)] : [],
});

function requestOf(call: ListenerCall): [method: string, path: string, body?: object] {
  const messages = `/channels/${call.channel}/messages`;
  switch (call.call) {
    case "thread": {
      const body = { name: call.name, auto_archive_duration: THREAD_MINUTES };
      return ["POST", `${messages}/${call.message}/threads`, body];
    }
    case "post":
      return ["POST", messages, bodyOf(call.content, call.button)];
    case "edit":
      return ["PATCH", `${messages}/${call.message}`, bodyOf(call.content, call.button)];
    case "remove":
      return ["DELETE", `${messages}/${call.message}`];
  }
}

/** Where to connect, and how many new sessions Discord still allows and for how long not. */
export interface GatewayAddress {
  url: string;
  remaining: number;
  resetAfterMs: number;
}
export interface Posts {
  call(call: ListenerCall): Promise<CallAnswer>;
  /** "refused" when Discord doesn't take the login, null when it can't say now. */
  gateway(): Promise<GatewayAddress | "refused" | null>;
}

export function createPosts(given: {
  login: string;
  fetch: typeof fetch;
  now: () => number;
}): Posts {
  const { login, now } = given;
  /** Until when Discord wants no more calls of one kind in one channel, or at all. */
  const rests = new Map<string, number>();
  // Discord blocks a machine that goes on asking with a login it refused.
  let refused = false;

  const ask = async (method: string, path: string, body?: object): Promise<Response | null> => {
    try {
      const response = await given.fetch(`${DISCORD_API}${path}`, {
        method,
        headers: {
          authorization: `Bot ${login}`,
          "user-agent": AGENT,
          ...(body && { "content-type": "application/json" }),
        },
        ...(body && { body: JSON.stringify(body) }),
        redirect: "manual",
        signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
      });
      if (response.status === 401) refused = true;
      return response;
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

  return {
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
    async call(call) {
      if (refused) return { ok: false, why: "refused" };
      const kind = `${call.call} ${call.channel}`;
      for (const [one, until] of rests) if (until <= now()) rests.delete(one);
      const rest = Math.max(rests.get("all") ?? 0, rests.get(kind) ?? 0) - now();
      if (rest > 0) return { ok: false, why: "slow-down", retryAfterMs: rest };
      const response = await ask(...requestOf(call));
      if (!response) return { ok: null };
      const { headers, status } = response;
      if (headers.get("x-ratelimit-remaining") === "0")
        rests.set(kind, now() + (Number(headers.get("x-ratelimit-reset-after")) || 0) * 1_000);
      if (status === 429) {
        await response.body?.cancel();
        const ms = Math.ceil((Number(headers.get("retry-after")) || 1) * 1_000);
        rests.set(headers.get("x-ratelimit-global") === "true" ? "all" : kind, now() + ms);
        return { ok: false, why: "slow-down", retryAfterMs: ms };
      }
      if (status === 204) return { ok: true, value: {} };
      if (status === 200 || status === 201) {
        // It is there, whether or not its id can be read.
        return { ok: true, value: { id: (await read(response))?.id } };
      }
      if (status === 400 && call.call === "thread" && (await read(response))?.code === HAS_THREAD)
        return { ok: true, value: { id: call.message } };
      await response.body?.cancel().catch(() => {});
      const why = FAILURES[status];
      return why ? { ok: false, why } : { ok: null };
    },
  };
}
