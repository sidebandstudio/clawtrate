// Discord as the service uses it: the only calls it may make and what each answer means. A command
// is answered through its own token, so no post needs a sign-in of the app's.
import type { ChatSendFailure } from "@clawtrate/core";
import { within } from "./room.ts";
import { record, type CallAnswer } from "./slack.ts";

export const DISCORD_API = "https://discord.com/api/v10";
/** Where a person's attachments are read. */
export const DISCORD_FILES = "https://cdn.discordapp.com";
export const DISCORD_TIMEOUT_MS = 10_000;

/** Every call the service may make. `answer` is the path of one command's own answers. */
const CALLS = {
  token: ["POST", "/oauth2/token"],
  revoke: ["POST", "/oauth2/token/revoke"],
  me: ["GET", "/users/@me"],
  edit: ["PATCH", "/messages/@original"],
  remove: ["DELETE", "/messages/@original"],
  follow: ["POST", ""],
} as const;
export type DiscordCall = keyof typeof CALLS;

export const PRIVATE = 64;
const NO_PREVIEWS = 4;

export interface DiscordGiven {
  form?: Record<string, string>;
  json?: object;
  basic?: { id: string; secret: string };
  bearer?: string;
  /** The app's id and one command's token: for `edit`, `remove` and `follow`. */
  answers?: { applicationId: string; token: string };
}
export type Discord = (call: DiscordCall, given: DiscordGiven) => Promise<CallAnswer>;

export const answersPath = ({ applicationId, token }: { applicationId: string; token: string }) =>
  `${DISCORD_API}/webhooks/${encodeURIComponent(applicationId)}/${encodeURIComponent(token)}`;

/** A command's token, as Discord writes one. */
export const commandToken = (value: unknown): string | null =>
  typeof value === "string" && /^[A-Za-z0-9_=.-]{1,1024}$/.test(value) ? value : null;

/** A post that mentions nobody and shows no previews. */
export const quiet = (content: string, flags = 0) => ({
  content,
  allowed_mentions: { parse: [] },
  flags: flags | NO_PREVIEWS,
});

const FAILURES: Record<number, ChatSendFailure> = {
  400: "refused",
  // The token is over, or was never one.
  401: "too-late",
  403: "permission-missing",
  404: "too-late",
  413: "too-long",
};

export function createDiscord(send: typeof fetch): Discord {
  return async (call, { form, json, basic, bearer, answers }) => {
    if (!Object.hasOwn(CALLS, call)) throw new Error("A Discord call that isn't on the list.");
    const [method, path] = CALLS[call];
    const onAnswer = call === "edit" || call === "remove" || call === "follow";
    if (onAnswer !== (answers !== undefined)) throw new Error("A Discord call without its place.");
    const headers: Record<string, string> = {};
    if (form) headers["content-type"] = "application/x-www-form-urlencoded";
    if (json) headers["content-type"] = "application/json";
    if (basic) headers.authorization = `Basic ${btoa(`${basic.id}:${basic.secret}`)}`;
    if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
    const body = form ? new URLSearchParams(form).toString() : json && JSON.stringify(json);
    try {
      return await within(DISCORD_TIMEOUT_MS, async (signal) =>
        discordAnswer(
          await send(`${answers ? answersPath(answers) : DISCORD_API}${path}`, {
            method,
            headers,
            ...(body !== undefined && { body }),
            redirect: "manual",
            signal,
          }),
        ),
      );
    } catch {
      return { ok: null };
    }
  };
}

export async function discordAnswer(response: Response): Promise<CallAnswer> {
  const { status } = response;
  if (status === 200) {
    const text = await response.text();
    return { ok: true, value: (text && record(JSON.parse(text))) || {} };
  }
  await response.body?.cancel();
  if (status === 204) return { ok: true, value: {} };
  if (status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    return { ok: false, why: "slow-down", ...(seconds > 0 && { retryAfterMs: seconds * 1000 }) };
  }
  const why = FAILURES[status];
  return why ? { ok: false, why } : { ok: null };
}

/** What the app registers at Discord, once, by hand. */
export const DISCORD_COMMANDS = [
  {
    type: 1,
    name: "ask",
    description: "Ask your bot. Only you see the answer.",
    integration_types: [0, 1],
    contexts: [0, 1, 2],
    options: [
      { type: 3, name: "question", description: "What your bot should do", required: true },
      { type: 11, name: "file", description: "A file or picture for your bot", required: false },
    ],
  },
  {
    type: 1,
    name: "clawtrate",
    description: "Link this channel to one of your bots.",
    integration_types: [0, 1],
    contexts: [0],
    options: [{ type: 1, name: "link", description: "Link this channel to one of your bots" }],
  },
  { type: 3, name: "Ask my bot", integration_types: [0, 1], contexts: [0, 1, 2] },
] as const;
