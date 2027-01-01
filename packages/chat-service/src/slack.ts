// Slack as the service uses it: the only methods it may call, what each answer means, and what it
// takes from an event. A name, a text or an error of Slack's never leaves this file for a log.
import type { ChatFace, ChatSendFailure } from "@clawtrate/core";
import { CHAT_CARD_MAX, CHAT_PART_MAX, chatLength } from "@clawtrate/core";
import { namesAnother, withoutPlaceLinks } from "./links.ts";
import { within } from "./room.ts";

export const SLACK_SCOPES = [
  "app_mentions:read",
  "assistant:write",
  "chat:write",
  "chat:write.customize",
  "commands",
  "files:read",
  "files:write",
  "im:history",
] as const;
/** What the app needs besides, once a person lets a bot read its channel. */
export const READ_SCOPES = ["channels:history", "channels:read"] as const;

/** Every method the service may call, and how it sends its arguments. */
const METHODS = {
  "oauth.v2.access": "form",
  "auth.revoke": "form",
  "chat.postMessage": "json",
  "chat.postEphemeral": "json",
  "chat.delete": "json",
  "chat.update": "json",
  "agents.sessions.setStatus": "json",
  "files.info": "form",
  "files.getUploadURLExternal": "form",
  "files.completeUploadExternal": "json",
  "users.conversations": "form",
  "conversations.history": "form",
  "conversations.replies": "form",
  "views.open": "json",
} as const;
export type SlackMethod = keyof typeof METHODS;

/** Slack hasn't answered by then: whether it took the call is unknown. */
export const SLACK_TIMEOUT_MS = 10_000;

/** What came of one call to Slack or Discord. */
export type CallAnswer =
  | { ok: true; value: Record<string, unknown> }
  /** The service said it did nothing. */
  | { ok: false; why: ChatSendFailure; retryAfterMs?: number }
  /** No answer, or one that leaves open whether it was done. */
  | { ok: null };

/** Slack's word for an app that a workspace's admin hasn't allowed yet. */
export const NOT_ALLOWED = "app_not_admin_approved";
/** Slack's and Discord's word for a person who pressed Cancel on their page. */
export const DECLINED = "access_denied";

const FAILURES: Record<string, ChatSendFailure> = {
  account_inactive: "sign-in-ended",
  invalid_auth: "sign-in-ended",
  not_authed: "sign-in-ended",
  token_expired: "sign-in-ended",
  token_revoked: "sign-in-ended",
  [NOT_ALLOWED]: "permission-missing",
  missing_scope: "permission-missing",
  no_permission: "permission-missing",
  channel_not_found: "place-gone",
  channel_is_archived: "place-gone",
  is_archived: "place-gone",
  not_in_channel: "place-gone",
  user_not_in_channel: "place-gone",
  msg_too_long: "too-long",
  ratelimited: "slow-down",
  rate_limited: "slow-down",
};
/** Slack documents these as maybe done. */
const UNSURE = new Set(["fatal_error", "internal_error", "request_timeout", "service_unavailable"]);

export interface SlackCall {
  token?: string;
  basic?: { id: string; secret: string };
  timeoutMs?: number;
}
export type Slack = (
  method: SlackMethod,
  body: Record<string, unknown>,
  auth: SlackCall,
) => Promise<CallAnswer>;

export function createSlack(send: typeof fetch): Slack {
  return async (method, body, { token, basic, timeoutMs = SLACK_TIMEOUT_MS }) => {
    if (!Object.hasOwn(METHODS, method)) throw new Error("A Slack method that isn't on the list.");
    const form = METHODS[method] === "form";
    const headers: Record<string, string> = {
      "content-type": form
        ? "application/x-www-form-urlencoded"
        : "application/json; charset=utf-8",
    };
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    if (basic) headers.authorization = `Basic ${btoa(`${basic.id}:${basic.secret}`)}`;
    let response: Response;
    let value: unknown;
    try {
      [response, value] = await within<[Response, unknown]>(timeoutMs, async (signal) => {
        const came = await send(`https://slack.com/api/${method}`, {
          method: "POST",
          headers,
          body: form
            ? new URLSearchParams(body as Record<string, string>).toString()
            : JSON.stringify(body),
          redirect: "manual",
          signal,
        });
        return [came, came.status === 429 ? null : await came.json()];
      });
      if (response.status === 429) {
        await response.body?.cancel();
        const seconds = Number(response.headers.get("retry-after"));
        return {
          ok: false,
          why: "slow-down",
          ...(seconds > 0 && { retryAfterMs: seconds * 1000 }),
        };
      }
    } catch {
      return { ok: null };
    }
    const answer = record(value);
    if (response.status !== 200 || !answer) return { ok: null };
    if (answer.ok === true) return { ok: true, value: answer };
    const error = typeof answer.error === "string" ? answer.error : "";
    if (answer.ok !== false || UNSURE.has(error)) return { ok: null };
    return { ok: false, why: Object.hasOwn(FAILURES, error) ? FAILURES[error]! : "refused" };
  };
}

export const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
/** One of Slack's or Discord's own ids, or a message's timestamp: nothing a person wrote. */
export const stableId = (value: unknown): string | null =>
  typeof value === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(value) ? value : null;

/** How a bot shows itself on what it posts. Both need `chat:write.customize`. */
export const dressed = (face: ChatFace) => ({
  username: face.name,
  ...(face.picture !== null && { icon_url: face.picture }),
});

/** Nothing in it can address someone, link anywhere or start Slack's formatting codes. */
export const plain = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Code between lines of `~~~`, or up to the end, and between backticks, in lines or in a line. */
const CODE =
  /^ {0,3}(~{3,})([^\n]*)([\s\S]*?)(?:(\n {0,3}\1~*[ \t]*)$|(?![\s\S]))|```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]+`/gm;
/**
 * Writes a bot's Markdown anew: `words` is given what stands outside code, `code` each piece of it.
 * Neither Slack nor Discord knows `~~~`, so that becomes the marks they do know.
 */
export function aroundCode(
  markdown: string,
  words: (text: string) => string,
  code: (text: string) => string = (text) => text,
): string {
  let [written, end] = ["", 0];
  for (const {
    index,
    0: whole,
    1: marks,
    2: info = "",
    3: body = "",
    4: close,
  } of markdown.matchAll(CODE)) {
    // With such marks inside, or more than a language after its own, it stays as it is.
    const known = marks && body.trim() && !body.includes("```") && /^[\w+#.-]*$/.test(info.trim());
    const piece = known ? `\`\`\`${info.trim()}${body}${close ? "\n```" : ""}` : whole;
    written += words(markdown.slice(end, index)) + code(piece);
    end = index + whole.length;
  }
  return written + words(markdown.slice(end));
}
/**
 * A bot's Markdown as Slack's own formatting. The words are made harmless first; the only codes
 * in the result are the links written here.
 */
export function toSlackText(markdown: string): string {
  // Links and code wait outside the text while the rest is formatted. So nothing in them changes,
  // and words after code in a line don't count as the beginning of one.
  const held: string[] = [];
  const kept = (piece: string) => `\u0000${held.push(piece) - 1}\u0000`;
  const text = aroundCode(
    plain(markdown).replaceAll("\u0000", ""),
    (words) => linked(words, kept),
    (code) => kept(code.replace(/^```[\w+#.-]+\n/, "```\n")),
  );
  // eslint-disable-next-line no-control-regex -- the mark that stands in for a link or code
  return styled(text).replace(/\u0000(\d+)\u0000/g, (_, index) => held[Number(index)]!);
}
/** The longest bold or struck words, and the longest name of a link, that are shown as such. */
const RUN = "{1,500}?";
/**
 * An address on its own, after the text was made harmless, also between `<` and `>`. It begins where
 * no longer word or scheme does, and ends at a space, a code mark or a full-width sign.
 */
const BARE =
  // eslint-disable-next-line no-control-regex -- the mark that stands in for a link
  /(?<![A-Za-z0-9+.-])(&lt;)?(https?:\/\/(?=[\p{L}\p{N}])(?:&amp;|[^\s&|`\u0000\u3000-\u303f\uff00-\uffef])+)(&gt;)?/gu;
const BOLD = new RegExp(`\\*\\*(?!\\s)([^\\n]${RUN})(?<!\\s)\\*\\*`, "g");
const STRUCK = new RegExp(`~~(?!\\s)([^\\n]${RUN})(?<!\\s)~~`, "g");
// Every pattern here reads a character a bounded number of times, whatever a bot writes.
function linked(text: string, kept: (link: string) => string): string {
  return withoutPlaceLinks(text)
    .replace(
      /!?\[([^[\]\n]{0,1000})\]\((https?:\/\/[^\s()|]+(?:\([^\s()|]*\)[^\s()|]*)*)\)/g,
      (_, name: string, url: string) =>
        namesAnother(name, url)
          ? `${name} (${kept(`<${url}>`)})`
          : kept(name ? `<${url}|${name}>` : `<${url}>`),
    )
    .replace(BARE, (whole, open = "", url: string, close = "", at: number, all: string) => {
      // In Slack's own code a name follows that sign, so such an address would lose its end.
      if (all[at + whole.length] === "|") return whole;
      const end = endOf(url);
      const link = kept(`<${url.slice(0, end)}>`);
      return open && close && end === url.length ? link : open + link + url.slice(end) + close;
    });
}
function styled(text: string): string {
  return text
    .replace(/^#{1,6}[ \t]+(\S.*)$/gm, (_, title: string) => heading(title))
    .replace(/^([ \t]*)[-*+][ \t]+/gm, "$1• ")
    .replace(/(?<![\w*])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![\w*])/g, "_$1_")
    .replace(BOLD, (_, words: string, at: number, all: string) => marked("*", words, at, all))
    .replace(STRUCK, (_, words: string, at: number, all: string) => marked("~", words, at, all))
    .replace(/^&gt; ?/gm, "> ");
}
/** Where an address ends: before what closes the sentence, the words or the brackets it stands in. */
function endOf(url: string): number {
  const extra = { ")": 0, "]": 0 };
  for (const each of url) {
    if (each === ")" || each === "]") extra[each] += 1;
    else if (each === "(") extra[")"] -= 1;
    else if (each === "[") extra["]"] -= 1;
  }
  let end = url.length;
  for (; ; end -= 1) {
    const last = url[end - 1]!;
    if (last === ")" || last === "]") {
      if (extra[last] <= 0) return end;
      extra[last] -= 1;
    } else if (!".,;:!?'\"*_~".includes(last) || url.endsWith("&amp;", end)) return end;
  }
}
/** Slack shows a mark right beside a letter as it is, so a space that nobody sees parts them. */
function marked(mark: "*" | "~", words: string, at: number, all: string): string {
  // eslint-disable-next-line no-control-regex -- the mark that stands in for a link
  const space = (beside = " ") => (/[\s\u0000!-/:-@[-`{-~]/.test(beside) ? "" : "\u200b");
  const end = at + words.length + 4;
  return `${space(all[at - 1])}${mark}${words}${mark}${space(all[end])}`;
}
/** A heading in bold: without the `#`s that may close it, and without bold of its own. */
function heading(title: string): string {
  const whole = title.trimEnd();
  let end = whole.length;
  while (end > 0 && whole[end - 1] === "#") end -= 1;
  // Only after a space do they close it: "C#" keeps its own.
  const words = (/\s/.test(whole[end - 1] ?? "") ? whole.slice(0, end) : whole).trimEnd();
  const plain = words.replaceAll("**", "");
  return plain.length > 500 ? plain : `**${plain}**`;
}

export const tooLong = (text: string): boolean => chatLength("slack", text) > CHAT_PART_MAX.slack;
export const tooLongForCard = (text: string): boolean =>
  chatLength("slack", text) > CHAT_CARD_MAX.slack;
