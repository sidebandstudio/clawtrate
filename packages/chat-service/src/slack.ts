// Slack as the service uses it: the only methods it may call, what each answer means, and what it
// takes from an event. A name, a text or an error of Slack's never leaves this file for a log.
import type { ChatFace, ChatSendFailure } from "@clawtrate/core";
import { CHAT_PART_MAX } from "@clawtrate/core";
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

/**
 * A bot's Markdown as Slack's own formatting. The words are made harmless first; the only codes
 * in the result are the links written here.
 */
export function toSlackText(markdown: string): string {
  // Fenced and inline code pass through; every other part is formatted.
  return plain(markdown)
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/)
    .map((part, index) => (index % 2 === 1 ? part.replace(/^```[\w+-]+\n/, "```\n") : styled(part)))
    .join("");
}
/** The longest bold or struck words, and the longest name of a link, that are shown as such. */
const RUN = "{1,500}?";
const BOLD = new RegExp(`\\*\\*(?!\\s)([^\\n]${RUN})(?<!\\s)\\*\\*`, "g");
const STRUCK = new RegExp(`~~(?!\\s)([^\\n]${RUN})(?<!\\s)~~`, "g");
// Every pattern here reads a character a bounded number of times, whatever a bot writes.
function styled(text: string): string {
  // Links wait outside the text while the rest is formatted, so nothing inside an address changes.
  const links: string[] = [];
  return (
    text
      .replaceAll("\u0000", "")
      .replace(
        /!?\[([^[\]\n]{0,1000})\]\((https?:\/\/[^\s()|]+(?:\([^\s()|]*\)[^\s()|]*)*)\)/g,
        (_, name, url) => {
          links.push(name ? `<${url}|${name}>` : `<${url}>`);
          return `\u0000${links.length - 1}\u0000`;
        },
      )
      .replace(/^#{1,6}[ \t]+(\S.*)$/gm, (_, title: string) => heading(title))
      .replace(/^([ \t]*)[-*+][ \t]+/gm, "$1• ")
      .replace(/(?<![\w*])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![\w*])/g, "_$1_")
      .replace(BOLD, "*$1*")
      .replace(STRUCK, "~$1~")
      .replace(/^&gt; ?/gm, "> ")
      // eslint-disable-next-line no-control-regex -- the mark that stands in for a link
      .replace(/\u0000(\d+)\u0000/g, (_, index) => links[Number(index)]!)
  );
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

export const tooLong = (text: string): boolean => text.length > CHAT_PART_MAX.slack;
