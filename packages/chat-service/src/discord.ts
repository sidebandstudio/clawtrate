// Discord as the service uses it: the only calls it may make and what each answer means. A command
// is answered through its own token, so no post needs a sign-in of the app's.
import { CHAT_CARD_MAX, type ChatSendFailure } from "@clawtrate/core";
import { namesAnother, withoutPlaceLinks } from "./links.ts";
import { DISCORD_LINK_PATH, WAITING_PATH, within } from "./room.ts";
import { aroundCode, record, type CallAnswer } from "./slack.ts";
import { LINES } from "./words.ts";

export const DISCORD_API = "https://discord.com/api/v10";
/** Where a person's attachments are read. */
export const DISCORD_FILES = "https://cdn.discordapp.com";
export const DISCORD_TIMEOUT_MS = 10_000;
/** Discord's own bound on one message. */
export const MESSAGE_MAX = 2_000;

/** Every call the service may make. `answer` is the path of one command's own answers. */
const CALLS = {
  token: ["POST", "/oauth2/token"],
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

/** Words on one line in which Discord reads no Markdown and no link, such as a file's name. */
export const exactly = (words: string): string =>
  words.replace(/\s+/g, " ").replace(/[\\*_~`|<[:]/g, "\\$&");

/** A time, which Discord shows each reader in their own zone. */
export const discordTime = (at: number): string => `<t:${Math.ceil(at / 1000)}:f>`;

/** Where a link's name ends and its address begins, however that is written. */
const TO = /\]\((?=\s*<?(\S{0,16}))/g;
/** The same with the whole of an address that is surely read as it stands. */
const ADDRESS =
  /\]\(\s*<?(https?:\/\/(?:\([^()\s\\]*\)|[^\s()<>\\])+)>?(?:\s+["'][^\n]*?["'])?\s*\)/iy;
/**
 * A bot's Markdown as Discord shows it. Discord reads it by itself, a bare address too. Only a link
 * whose name looks like another address says where it goes, also in what may or may not be code.
 * Each makes the text one longer at most.
 */
export function toDiscordText(markdown: string): string {
  const text = aroundCode(markdown, withoutPlaceLinks);
  const blocks = codeBlocks(text);
  let [written, end] = ["", 0];
  for (const { index, 1: begins } of text.matchAll(TO)) {
    if (index < end || !/^https?:/i.test(begins!.replaceAll("\\", ""))) continue;
    const { from, isIts } = bracketOf(text, index);
    if (from < 0 || blocks.some(([start, over]) => from >= start && index < over)) continue;
    // One that is written already, or may be another's, stays.
    const goes = isIts && from >= end;
    ADDRESS.lastIndex = index;
    const whole = goes ? ADDRESS.exec(text) : null;
    if (!namesAnother(text.slice(from + 1, index), whole?.[1] ?? "")) continue;
    if (goes) written += text.slice(end, from);
    written += text.slice(goes ? from + 1 : end, index);
    // Without its brackets it is no link, wherever its address ends.
    written += whole ? ` (<${whole[1]}>)` : " (";
    end = index + (whole?.[0].length ?? 2);
  }
  return written + text.slice(end);
}
/**
 * A waiting answer and the line about its files, as the person sees both. Null where that is too
 * long for one message: then nothing may say that they can look at it.
 */
export function cardText(markdown: string, note: unknown): string | null {
  if (markdown.length > CHAT_CARD_MAX.discord) return null;
  const files = typeof note === "string" && note ? `\n-# ${exactly(note)}` : "";
  const shown = toDiscordText(markdown) + files;
  return shown.length > MESSAGE_MAX ? null : shown;
}
/**
 * The bracket that opens the name ending at `end`: the last one that isn't closed before. Without
 * one the name may begin at the first there is.
 */
function bracketOf(text: string, end: number): { from: number; isIts: boolean } {
  let [closed, first] = [0, -1];
  for (let at = end - 1; at >= 0; at -= 1) {
    if (text[at] === "]") closed += 1;
    else if (text[at] === "[") {
      if (closed === 0) return { from: at, isIts: true };
      closed -= 1;
      first = at;
    }
  }
  return { from: first, isIts: false };
}
/**
 * Where the blocks stand that Discord surely shows as code. After the first one that leaves a doubt
 * none is sure: a mark before it may end inside it, and then the rest of it is no code.
 */
function codeBlocks(text: string): [number, number][] {
  const blocks: [number, number][] = [];
  let [outside, end] = ["", 0];
  for (const { index, 0: whole, 1: body } of text.matchAll(/^```([\s\S]*?)```/gm)) {
    outside += text.slice(end, index);
    const isEmpty = body!.replace(/^[\w+#.-]+\n/, "").trim() === "";
    const crosses =
      [..."`*_~|"].some((mark) => outside.includes(mark) && body!.includes(mark)) ||
      (outside.includes("<") && body!.includes(">"));
    if (isEmpty || crosses || outside.includes("```")) break;
    end = index + whole.length;
    blocks.push([index, end]);
  }
  return blocks;
}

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

/** What the app may do in a server, by Discord's own bits: what its answer to a mention needs. */
const SERVER_RIGHTS = [
  1n << 10n, // View Channels
  1n << 11n, // Send Messages
  1n << 15n, // Attach Files
  1n << 35n, // Create Public Threads
  1n << 38n, // Send Messages in Threads
].reduce((all, one) => all | one);

/** Discord's own page that adds the app to a server, which whoever manages that one may. */
export const addToServer = (applicationId: string): string =>
  `https://discord.com/oauth2/authorize?${new URLSearchParams({
    client_id: applicationId,
    // It brings the commands too.
    scope: "bot",
    permissions: String(SERVER_RIGHTS),
    integration_type: "0",
  })}`;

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

/** "Open Clawtrate", to the page that does it: a link in Discord opens only a web address. */
export const opensClawtrate = (origin: string, linkBot = false) => ({
  type: 1,
  components: [
    {
      type: 2,
      style: 5,
      label: LINES.openClawtrate(),
      url: `${origin}${linkBot ? DISCORD_LINK_PATH : WAITING_PATH}`,
    },
  ],
});
